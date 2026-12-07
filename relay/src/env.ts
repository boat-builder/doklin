// The relay's environment: what wrangler.jsonc binds and what its secret
// store holds.

import type { Signer } from "./signer";

export interface Env {
  /** The one holder of the token Apple is shown (signer.ts). */
  SIGNER: DurableObjectNamespace<Signer>;
  /** How much one device is sent in a minute, keyed by its address. A
   *  deployment without it is not checked, and neither are the tests. */
  DEVICE_RATE?: RateLimit;
  /** Doklin's Apple push key for the App Store and TestFlight — the text of
   *  the `.p8` file — and that key's id: `wrangler secret put`. */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  /** The same for builds run from Xcode, which are on Apple's sandbox: a
   *  key of Apple's is for one of the two. A relay without them sends
   *  nothing to such a build. */
  APNS_SANDBOX_KEY?: string;
  APNS_SANDBOX_KEY_ID?: string;
}
