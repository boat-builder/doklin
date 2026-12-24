// What the relay says to Apple, and how it reads the answer. Nothing here
// touches the network or a binding: index.ts sends what this builds.
//
// Apple takes a notification for an app only from whoever holds that app's
// push key, so the key is here and nowhere else. What a workspace's worker
// hands over is sealed for one device (cloud-worker/src/push.ts): the relay
// passes it on as it came, beside a line of its own that names nobody, and
// the phone unseals it before anything shows. Word that something was read
// somewhere else goes the same way, with no line: there is nothing to show.

/** Which of Apple's two services a device is on: a build from TestFlight or
 *  the App Store is `production`, one run from Xcode is `sandbox`. An
 *  address is good on its own service only. */
export type Environment = "production" | "sandbox";

/** What a notification is of, as the row it came from says
 *  (cloud-worker/src/notifications.ts). */
export type Kind = "mention" | "tagged" | "answered" | "shared";

/** What is handed over: a notification of one of those kinds, or `read`: no
 *  notification, but word that its person has read some somewhere else,
 *  which shows nothing on the phone and has the app there take their
 *  banners down. */
export type Handed = Kind | "read";

/** One notification for one device, as a workspace's worker hands it over
 *  (`sendPushes`, cloud-worker/src/push.ts: change both). */
export type Push = {
  /** The device's address: the token Apple gave the app there, hex. */
  to: string;
  env: Environment;
  kind: Handed;
  /** The notification's own id. One told again takes the place of itself.
   *  For a `read`, a name for what it says, by the same rule. */
  id: string;
  /** The notification, sealed for that device: base64. */
  sealed: string;
  /** Which of the device's keys it was sealed with. */
  key: string;
};

/** What became of one: Apple took it; the address is no longer the app's on
 *  that device, so its sender forgets it; it was not sent now and is worth
 *  trying again; or it is never worth sending again as it is. */
export type Result = "sent" | "gone" | "later" | "refused";

/** The iPhone app, as Apple knows it, and the team whose key signs for it:
 *  ios/Doklin.xcodeproj says both, and the tests hold these to it. */
export const TOPIC = "com.sherin.doklin.ios";
export const TEAM = "H7PXDFJXSP";

const HOSTS: Record<Environment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

/** What a banner says where the phone could not unseal it: it was restarted
 *  and not unlocked since, or its key is gone. The only words of a
 *  notification the relay or Apple ever see, and they name nobody. */
export const LINES: Record<Kind, string> = {
  mention: "You were mentioned in Doklin",
  tagged: "You were named on a document in Doklin",
  answered: "Your agent answered you in Doklin",
  shared: "Something was shared with you in Doklin",
};

/** How many one request carries. Each is a request to Apple, and a Worker
 *  on Cloudflare's free plan makes fifty outside requests at most. */
export const MOST = 40;

/** How long Apple keeps one for a device that is off, in seconds. Past a
 *  day its person has seen it somewhere else, and it is in the list. */
const KEPT_FOR = 24 * 60 * 60;

/** Apple takes 4096 bytes of notification and no more. */
const MOST_BYTES = 4096;

/** A device's address is the token Apple gave the app there, in lower-case
 *  hex: 32 bytes today, and Apple says not to count on that. A workspace's
 *  worker takes a sign-up by the same rule (cloud-worker/src/push.ts), and
 *  so does the engine that makes one (engine/build.rs reads the two lines). */
export const ADDRESS_MIN = 64;
export const ADDRESS_MAX = 200;
export const ADDRESS_RE = new RegExp(`^[0-9a-f]{${ADDRESS_MIN},${ADDRESS_MAX}}$`);
/** What a device calls a key of its own: this many hex digits (the engine
 *  mints one, engine/build.rs). */
export const KEY_ID_LENGTH = 16;
export const KEY_ID_RE = new RegExp(`^[a-f0-9]{${KEY_ID_LENGTH}}$`);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The notification as Apple is sent it. A `read` has nothing a phone
 *  shows: only what wakes the app, which is all Apple lets one that is to
 *  wake it hold. */
export function payloadOf(push: Push): string {
  if (push.kind === "read") return JSON.stringify({ aps: { "content-available": 1 }, sealed: push.sealed, key: push.key });
  return JSON.stringify({
    aps: { alert: { body: LINES[push.kind] }, sound: "default", "mutable-content": 1 },
    sealed: push.sealed,
    key: push.key,
  });
}

/** Whether Apple would take it. A sender asks before it sends: a request
 *  holding one that does not fit is refused whole. */
export const fits = (push: Push): boolean => new TextEncoder().encode(payloadOf(push)).length <= MOST_BYTES;

/** `body` as a request carries it: the notifications, or a sentence saying
 *  what is wrong with it. */
export function readPushes(body: unknown): Push[] | string {
  const list = isObject(body) ? body.pushes : undefined;
  if (!Array.isArray(list) || list.length === 0 || list.length > MOST) {
    return `pushes is a list of 1 to ${MOST} notifications`;
  }
  const out: Push[] = [];
  for (const item of list as unknown[]) {
    if (!isObject(item)) return "each of pushes is {to, env, kind, id, sealed, key}";
    const { to, env, kind, id, sealed, key } = item;
    if (typeof to !== "string" || !ADDRESS_RE.test(to)) return "to is a device's address: the token Apple gave it, in lower-case hex";
    if (env !== "production" && env !== "sandbox") return 'env is "production" or "sandbox"';
    if (kind !== "read" && !(typeof kind === "string" && Object.hasOwn(LINES, kind))) {
      return 'kind is "mention", "tagged", "answered", "shared" or "read"';
    }
    if (typeof id !== "string" || !ID_RE.test(id)) return "id is the notification's id: 64 letters, digits, - and _ at most";
    if (typeof key !== "string" || !KEY_ID_RE.test(key)) return `key is the id of the key it was sealed with: ${KEY_ID_LENGTH} hex digits`;
    if (typeof sealed !== "string" || !BASE64_RE.test(sealed)) return "sealed is the sealed notification, in base64";
    const push: Push = { to, env, kind: kind as Handed, id, sealed, key };
    if (!fits(push)) {
      return `sealed is too long: Apple takes ${MOST_BYTES} bytes of notification and no more`;
    }
    out.push(push);
  }
  return out;
}

/**
 * How Apple is to treat one. A notification is shown at once, and kept a
 * day for a phone that is off. A `read` shows nothing, so by Apple's rule it
 * is the kind that only wakes the app and goes at the lower of its two
 * speeds; and it is kept for nobody (0): Apple keeps one thing an app for a
 * phone that is off, and a `read` kept would take the place of a
 * notification kept.
 */
function treatment(push: Push, now: number): { type: string; priority: string; expiration: string } {
  if (push.kind === "read") return { type: "background", priority: "5", expiration: "0" };
  return { type: "alert", priority: "10", expiration: String(Math.floor(now / 1000) + KEPT_FOR) };
}

/** The request that hands one to Apple, signed with `token`. */
export function requestFor(push: Push, token: string, now: number): { url: string; init: RequestInit } {
  const { type, priority, expiration } = treatment(push, now);
  return {
    url: `${HOSTS[push.env]}/3/device/${push.to}`,
    init: {
      method: "POST",
      headers: {
        authorization: `bearer ${token}`,
        "apns-topic": TOPIC,
        "apns-push-type": type,
        "apns-priority": priority,
        "apns-expiration": expiration,
        "apns-collapse-id": push.id,
        "content-type": "application/json",
      },
      body: payloadOf(push),
    },
  };
}

/** Apple said the token it was shown has run out: the one answer that has
 *  the relay make another and try once more. */
export const tokenRanOut = (status: number, reason: string): boolean => status === 403 && reason === "ExpiredProviderToken";

/** Apple's answer, as its sender is told it. An address Apple no longer
 *  knows, or one that is another app's or the other service's, is `gone`.
 *  What Apple was too busy for, or would not take from this relay just now
 *  (its key, its token), is `later`: nothing about the notification. Anything
 *  else Apple refuses is the notification itself. */
export function resultOf(status: number, reason: string): Result {
  if (status === 200) return "sent";
  if (status === 410) return "gone";
  if (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic")) return "gone";
  if (status === 403 || status === 429 || status >= 500) return "later";
  return "refused";
}

/* ---------- The token Apple is shown ---------- */

const base64url = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const text64 = (value: unknown): string => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** The key as Apple hands it out: a `.p8` file, which is PEM around PKCS #8. */
function keyBytes(p8: string): Uint8Array {
  const body = p8.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const raw = atob(body);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * A token Apple takes in place of the key: who signs (`TEAM`), with which
 * key, and when (`now`, in milliseconds), signed with the key itself. Apple
 * takes one for an hour from the time it says. Throws when `p8` is no key.
 */
export async function mintToken(p8: string, keyId: string, now: number): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", keyBytes(p8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signed = `${text64({ alg: "ES256", kid: keyId })}.${text64({ iss: TEAM, iat: Math.floor(now / 1000) })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(signed));
  return `${signed}.${base64url(new Uint8Array(signature))}`;
}
