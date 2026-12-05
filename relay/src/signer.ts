// The one holder of the token Apple is shown.
//
// Apple takes a token for an hour, and counts it against the relay when a
// new one turns up more often than every twenty minutes. A Worker runs in
// many places at once and each would make its own, so one object makes it
// and every request asks that object: the same token everywhere, kept
// across restarts, made again once it is `FRESH_FOR` old.

import { DurableObject } from "cloudflare:workers";
import { mintToken, type Environment } from "./apns";
import type { Env } from "./env";

/** How long a token is used: past Apple's twenty minutes, and well short of
 *  its hour, which a request on its way must not cross. */
export const FRESH_FOR = 45 * 60 * 1000;

type Held = { token: string; at: number; keyId: string };

export class Signer extends DurableObject<Env> {
  /** One asking at a time: two never make a token each. */
  private last: Promise<unknown> = Promise.resolve();

  /**
   * The token for one of Apple's services: the one held while it is fresh
   * and its key is still the relay's, or a new one. `not` is a token Apple
   * just said has run out: that one is never answered again. Null when the
   * relay has no key for that service, or the one it has is no key.
   */
  token(env: Environment, not?: string): Promise<string | null> {
    const next = this.last.then(() => this.current(env, not));
    this.last = next.catch(() => null);
    return next;
  }

  private async current(env: Environment, not: string | undefined): Promise<string | null> {
    const p8 = env === "production" ? this.env.APNS_KEY : this.env.APNS_SANDBOX_KEY;
    const keyId = env === "production" ? this.env.APNS_KEY_ID : this.env.APNS_SANDBOX_KEY_ID;
    if (!p8 || !keyId) return null;
    const now = Date.now();
    const held = await this.ctx.storage.get<Held>(env);
    if (held && held.keyId === keyId && held.token !== not && now - held.at < FRESH_FOR) return held.token;
    let token: string;
    try {
      token = await mintToken(p8, keyId, now);
    } catch {
      // Says which secret, and nothing of what it holds.
      console.error(`the relay's ${env} key could not be read: it is not a .p8 file's text`);
      return null;
    }
    await this.ctx.storage.put<Held>(env, { token, at: now, keyId });
    return token;
  }
}
