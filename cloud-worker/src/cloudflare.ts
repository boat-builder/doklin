// Cloudflare's API, as the worker asks it with the token the superadmin
// connected once (`CLOUDFLARE_TOKEN`, update.ts): to update itself
// (update.ts) and to read what the account has used (usage.ts). Which
// account and which worker the token was found to reach are D1 `settings`
// rows, `cloudflare.account` and `cloudflare.script`, written when it was
// connected.

import type { Env } from "./env";
import { withDb } from "./schema";

/** Cloudflare's API. */
const API = "https://api.cloudflare.com/client/v4";

export type Answer = { status: number; result: unknown; error: string | null };

/** One call to Cloudflare's API with `token`: its status, its `result`, and
 *  the first error it gave. */
export async function cloudflare(token: string, path: string, init: RequestInit = {}): Promise<Answer> {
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

export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** What Cloudflare's GraphQL Analytics API answered: its `data`, or why
 *  not. `refused` is a token that may not read the account's analytics
 *  (Account Analytics, Read). */
export type Analytics = { data: unknown } | { refused: boolean; error: string };

/** One query to Cloudflare's GraphQL Analytics API. It answers 200 with
 *  `errors` beside no `data` as readily as with a status of its own. */
export async function analytics(token: string, query: string, variables: Record<string, unknown>): Promise<Analytics> {
  let res: Response;
  try {
    res = await fetch(`${API}/graphql`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    return { refused: false, error: "Cloudflare couldn't be reached" };
  }
  const body = (await res.json().catch(() => null)) as {
    data?: unknown;
    errors?: { message?: unknown; extensions?: { code?: unknown } }[] | null;
  } | null;
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  if (res.ok && body?.data != null && errors.length === 0) return { data: body.data };
  const refused =
    res.status === 401 ||
    res.status === 403 ||
    errors.some((e) => e?.extensions?.code === "authz" || (typeof e?.message === "string" && /not authori[sz]ed|authz|permission/i.test(e.message)));
  const said = errors.find((e) => typeof e?.message === "string")?.message;
  return { refused, error: typeof said === "string" ? said : `${res.status}` };
}

/** Which account and which worker the stored token reaches. */
export type Place = { account: string; script: string };

/** The place out of `settings` rows, or null before Cloudflare was connected. */
export function placeOf(settings: ReadonlyMap<string, string>): Place | null {
  const account = settings.get("cloudflare.account");
  const script = settings.get("cloudflare.script");
  return account && script ? { account, script } : null;
}

export async function readPlace(env: Env): Promise<Place | null> {
  const rows = await withDb(env, (db) =>
    db.prepare("SELECT key, value FROM settings WHERE key IN ('cloudflare.account', 'cloudflare.script')").all<{ key: string; value: string }>(),
  );
  return placeOf(new Map((rows?.results ?? []).map((r) => [r.key, r.value])));
}
