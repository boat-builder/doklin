// What the domain holds for somebody that is a secret somewhere else — a
// key to their account with another service (integrations.ts) — is sealed
// before it is a row: AES-256-GCM, a fresh nonce each time, bound to the
// row and the column it is for, so one moved to another row does not open.
//
// The key is an object of the bucket, made by the first thing sealed. The
// database alone — an export of it, a query's answer — then holds nothing
// that opens; whoever holds the whole Cloudflare account can open
// everything there, as they can read every document. It is not derived from
// the domain's key (`OWNER_TOKEN`): a recovery replaces that, and an agent
// that did the setup has seen it.
//
// It is read again for each request that needs it and never kept: a wipe
// takes it with the rest of the bucket.

import type { Env } from "./env";
import { SEAL_KEY } from "./layout";
import { sharedEnv } from "./spaces";

const NONCE_BYTES = 12;

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export type Sealer = {
  /** `text` sealed, for the place `what` names. */
  seal(text: string, what: string): Promise<string>;
  /** What was sealed for `what`, or null when this is not it. */
  open(sealed: string, what: string): Promise<string | null>;
};

/** What seals and opens here. Two requests that make the key at once end up
 *  with one: the bucket keeps the first. */
export async function sealer(env: Env): Promise<Sealer> {
  const bucket = sharedEnv(env).DATA;
  let held = await bucket.get(SEAL_KEY);
  if (!held) {
    await bucket.put(SEAL_KEY, crypto.getRandomValues(new Uint8Array(32)), { onlyIf: { etagDoesNotMatch: "*" } });
    held = await bucket.get(SEAL_KEY);
  }
  if (!held) throw new Error("the bucket did not keep the key it was given");
  const key = await crypto.subtle.importKey("raw", await held.arrayBuffer(), "AES-GCM", false, ["encrypt", "decrypt"]);
  const told = (what: string) => new TextEncoder().encode(what);
  return {
    async seal(text, what) {
      const iv = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
      const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: told(what) }, key, new TextEncoder().encode(text));
      const out = new Uint8Array(NONCE_BYTES + sealed.byteLength);
      out.set(iv);
      out.set(new Uint8Array(sealed), NONCE_BYTES);
      return toBase64(out);
    },
    async open(sealed, what) {
      try {
        const bytes = fromBase64(sealed);
        const opened = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: bytes.slice(0, NONCE_BYTES), additionalData: told(what) },
          key,
          bytes.slice(NONCE_BYTES),
        );
        return new TextDecoder().decode(opened);
      } catch {
        return null;
      }
    },
  };
}
