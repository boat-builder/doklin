// Tests for the push relay — plain node, nothing deployed, and Apple never
// asked:
//
//   node relay/test/run.mjs
//
// The relay is compiled from src/ in-process through vite, the way
// cloud-worker/test/run.mjs compiles the cloud worker. Apple is `fetch`,
// replaced here; the object that holds the token is the real class
// (src/signer.ts), over a map in place of its storage.

import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "vite";

const relayDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** `cloudflare:workers` is the runtime's own: what the relay takes from it
 *  is the class a Durable Object extends, which holds its state and its
 *  environment. */
const runtime = {
  name: "cloudflare-workers",
  resolveId: (id) => (id === "cloudflare:workers" ? "\0cloudflare-workers" : null),
  load: (id) =>
    id === "\0cloudflare-workers"
      ? "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }"
      : null,
};

const out = await build({
  configFile: false,
  logLevel: "warn",
  plugins: [runtime],
  build: {
    write: false,
    target: "es2022",
    lib: { entry: path.join(relayDir, "src", "index.ts"), formats: ["es"], fileName: "relay" },
  },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const { default: relay, Signer } = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
const apns = await importSource("apns.ts");

/** One of the relay's pure modules by itself, for what index.ts does not export. */
async function importSource(file) {
  const built = await build({
    configFile: false,
    logLevel: "warn",
    plugins: [runtime],
    build: { write: false, target: "es2022", lib: { entry: path.join(relayDir, "src", file), formats: ["es"], fileName: "m" } },
  });
  const code = (Array.isArray(built) ? built[0] : built).output.find((o) => o.type === "chunk").code;
  return import(`data:text/javascript,${encodeURIComponent(code)}#${file}`);
}

/* ---------- Harness ---------- */

/** A push key as Apple hands one out: a P-256 key, PKCS #8, in PEM. */
const newKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { p8: privateKey.export({ type: "pkcs8", format: "pem" }), publicKey };
};
const PRODUCTION = newKey();
const SANDBOX = newKey();

/** The namespace of the one object, which is the real class: made once, as
 *  the runtime makes it, and kept between requests. `storage` is what it
 *  has written down. */
function signerNamespace(envOf) {
  const storage = new Map();
  let object = null;
  return {
    storage,
    /** The runtime put the object to sleep: the next request finds a new one, over what was stored. */
    restart: () => (object = null),
    idFromName: (name) => name,
    get: (id) => {
      assert.equal(id, "apple", "one object, by one name");
      object ??= new Signer(
        { storage: { get: async (key) => storage.get(key), put: async (key, value) => void storage.set(key, structuredClone(value)) } },
        envOf(),
      );
      return object;
    },
  };
}

function newEnv(extra = {}) {
  const env = {
    APNS_KEY: PRODUCTION.p8,
    APNS_KEY_ID: "PRODKEY123",
    APNS_SANDBOX_KEY: SANDBOX.p8,
    APNS_SANDBOX_KEY_ID: "SANDKEY456",
    ...extra,
  };
  env.SIGNER = signerNamespace(() => env);
  return env;
}

/** Apple, for the length of `fn`: every request it was sent, each answered by `answer`. */
async function withApple(answer, fn) {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const request = { url: String(url), headers: init.headers, body: JSON.parse(init.body), method: init.method };
    sent.push(request);
    const said = await answer(request, sent.length);
    if (said instanceof Error) throw said;
    const [status, reason] = Array.isArray(said) ? said : [said ?? 200];
    return new Response(status === 200 ? null : JSON.stringify({ reason }), { status });
  };
  try {
    return await fn(sent);
  } finally {
    globalThis.fetch = real;
  }
}

const ask = async (env, body, { method = "POST", at = "/v1/push" } = {}) => {
  const init = { method };
  if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
  const res = await relay.fetch(new Request(`https://push.doklin.cc${at}`, init), env);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // a line of text
  }
  return { status: res.status, text, json, headers: res.headers };
};

const ADDRESS = "ab".repeat(32);
const push = (extra = {}) => ({ to: ADDRESS, env: "production", kind: "mention", id: "n-0123456789abcdef", sealed: "c2VhbGVk", key: "0123456789abcdef", ...extra });

/** A token's three parts, read, and whether `publicKey` signed it. */
function readToken(token, publicKey) {
  const [head, claims, signature] = token.split(".");
  const read = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  const signed = verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  return { head: read(head), claims: read(claims), signed };
}
const tokenOf = (request) => request.headers.authorization.replace(/^bearer /, "");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}

/* ---------- Tests ---------- */

await test("a notification goes to Apple as it came, beside a line that names nobody, signed with the relay's key", async () => {
  const env = newEnv();
  const before = Math.floor(Date.now() / 1000);
  await withApple(() => 200, async (sent) => {
    const res = await ask(env, {
      pushes: [
        push(),
        push({ kind: "shared", id: "n-fedcba9876543210", env: "sandbox", to: "cd".repeat(40) }),
        push({ kind: "tagged", id: "n-00112233445566aa" }),
      ],
    });
    assert.deepEqual([res.status, res.json], [200, { results: ["sent", "sent", "sent"] }]);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(sent.length, 3);
    const sentAs = (id) => sent.find((s) => s.headers["apns-collapse-id"] === id);
    const [mention, shared, tagged] = [sentAs("n-0123456789abcdef"), sentAs("n-fedcba9876543210"), sentAs("n-00112233445566aa")];
    assert.equal(tagged.body.aps.alert.body, "You were named on a document in Doklin", "a person tag's line names nobody either");

    assert.equal(mention.url, `https://api.push.apple.com/3/device/${ADDRESS}`);
    assert.equal(mention.method, "POST");
    const { authorization: _a, "apns-expiration": expires, ...headers } = mention.headers;
    assert.deepEqual(headers, {
      "apns-topic": apns.TOPIC,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-collapse-id": "n-0123456789abcdef",
      "content-type": "application/json",
    });
    assert.ok(Number(expires) >= before + 86400 && Number(expires) <= before + 86400 + 5, "Apple keeps it a day for a phone that is off");
    assert.deepEqual(mention.body, {
      aps: { alert: { body: "You were mentioned in Doklin" }, sound: "default", "mutable-content": 1 },
      sealed: "c2VhbGVk",
      key: "0123456789abcdef",
    });
    const token = readToken(tokenOf(mention), PRODUCTION.publicKey);
    assert.deepEqual(token.head, { alg: "ES256", kid: "PRODKEY123" });
    assert.equal(token.claims.iss, apns.TEAM);
    assert.ok(token.claims.iat >= before && token.claims.iat <= before + 5);
    assert.ok(token.signed, "signed with the production key");

    assert.equal(shared.url, `https://api.sandbox.push.apple.com/3/device/${"cd".repeat(40)}`, "a build from Xcode is on Apple's sandbox");
    assert.equal(shared.body.aps.alert.body, "Something was shared with you in Doklin");
    assert.equal(shared.headers["apns-collapse-id"], "n-fedcba9876543210");
    const other = readToken(tokenOf(shared), SANDBOX.publicKey);
    assert.deepEqual([other.head.kid, other.signed], ["SANDKEY456", true], "which has a key of its own");
  });
});

await test("word that something was read goes to Apple as what only wakes the app: nothing to show, the lower speed, and kept for nobody", async () => {
  const env = newEnv();
  await withApple(() => 200, async (sent) => {
    const res = await ask(env, { pushes: [push({ kind: "read", id: "read-0123456789abcdef" }), push()] });
    assert.deepEqual([res.status, res.json], [200, { results: ["sent", "sent"] }]);
    const [read, mention] = sent;
    assert.equal(read.url, `https://api.push.apple.com/3/device/${ADDRESS}`);
    const { authorization: _a, ...headers } = read.headers;
    assert.deepEqual(headers, {
      "apns-topic": apns.TOPIC,
      "apns-push-type": "background",
      "apns-priority": "5",
      "apns-expiration": "0",
      "apns-collapse-id": "read-0123456789abcdef",
      "content-type": "application/json",
    });
    // Apple's rule for one that wakes the app: `content-available` and nothing else of its own.
    assert.deepEqual(read.body, { aps: { "content-available": 1 }, sealed: "c2VhbGVk", key: "0123456789abcdef" });
    assert.ok(readToken(tokenOf(read), PRODUCTION.publicKey).signed);
    assert.equal(mention.headers["apns-push-type"], "alert", "a notification beside it goes as ever");
  });
  assert.equal(apns.fits(push({ kind: "read", sealed: "A".repeat(4000) })), true);
  assert.equal(apns.fits(push({ kind: "read", sealed: "A".repeat(4096) })), false, "Apple's size is the same for it");
});

await test("the app and the team are what the Xcode project says", () => {
  const project = readFileSync(path.join(relayDir, "..", "ios", "Doklin.xcodeproj", "project.pbxproj"), "utf8");
  const all = (re) => [...new Set([...project.matchAll(re)].map((m) => m[1]))];
  assert.deepEqual(all(/DEVELOPMENT_TEAM = (\w+);/g), [apns.TEAM]);
  assert.ok(all(/PRODUCT_BUNDLE_IDENTIFIER = ([\w.]+);/g).includes(apns.TOPIC), "the app's own bundle id");
});

await test("one token is made and used until it is forty-five minutes old, across requests and restarts", async () => {
  const env = newEnv();
  await withApple(() => 200, async (sent) => {
    await ask(env, { pushes: [push(), push({ id: "n-1" }), push({ id: "n-2" })] });
    await ask(env, { pushes: [push()] });
    env.SIGNER.restart();
    await ask(env, { pushes: [push()] });
    assert.equal(new Set(sent.map(tokenOf)).size, 1, "five notifications, three requests, one token");
    const held = env.SIGNER.storage.get("production");
    assert.deepEqual([held.token, held.keyId], [tokenOf(sent[0]), "PRODKEY123"]);
    assert.equal(env.SIGNER.storage.has("sandbox"), false, "none is made for a service nothing was sent on");

    // Forty-four minutes old, it is still the one. A minute more, and another is made.
    env.SIGNER.storage.set("production", { ...held, at: Date.now() - 44 * 60 * 1000 });
    env.SIGNER.restart();
    await ask(env, { pushes: [push()] });
    assert.equal(tokenOf(sent.at(-1)), held.token);
    env.SIGNER.storage.set("production", { ...held, at: Date.now() - 46 * 60 * 1000 });
    await ask(env, { pushes: [push()] });
    assert.notEqual(tokenOf(sent.at(-1)), held.token);
    assert.ok(readToken(tokenOf(sent.at(-1)), PRODUCTION.publicKey).signed);

    // The relay's key replaced: what the old one signed is not used again.
    const next = newKey();
    env.APNS_KEY = next.p8;
    env.APNS_KEY_ID = "NEWKEY789";
    await ask(env, { pushes: [push()] });
    const token = readToken(tokenOf(sent.at(-1)), next.publicKey);
    assert.deepEqual([token.head.kid, token.signed], ["NEWKEY789", true]);
  });
});

await test("Apple says the token ran out: another is made, and that notification is tried once more", async () => {
  const env = newEnv();
  let first;
  await withApple(
    (request) => {
      first ??= tokenOf(request);
      return tokenOf(request) === first ? [403, "ExpiredProviderToken"] : 200;
    },
    async (sent) => {
      const res = await ask(env, { pushes: [push(), push({ id: "n-2" })] });
      assert.deepEqual(res.json, { results: ["sent", "sent"] });
      assert.equal(sent.length, 4, "each was sent again");
      assert.equal(new Set(sent.map(tokenOf)).size, 2, "with the one new token");
      assert.notEqual(env.SIGNER.storage.get("production").token, first, "which is the one held from then on");
    },
  );
  // Apple saying so of every token is not asked for ever.
  await withApple(() => [403, "ExpiredProviderToken"], async (sent) => {
    assert.deepEqual((await ask(env, { pushes: [push()] })).json, { results: ["later"] });
    assert.equal(sent.length, 2);
  });
});

await test("what became of each is said one by one: gone, later, refused", async () => {
  const env = newEnv();
  const answers = [
    [[410, "Unregistered"], "gone"],
    [[410, "ExpiredToken"], "gone"],
    [[400, "BadDeviceToken"], "gone"],
    [[400, "DeviceTokenNotForTopic"], "gone"],
    [[429, "TooManyRequests"], "later"],
    [[500, "InternalServerError"], "later"],
    [[503, "ServiceUnavailable"], "later"],
    [[403, "InvalidProviderToken"], "later"],
    [[400, "BadCollapseId"], "refused"],
    [[413, "PayloadTooLarge"], "refused"],
    [new Error("the connection dropped"), "later"],
    [200, "sent"],
  ];
  const errors = [];
  const error = console.error;
  console.error = (line) => errors.push(line);
  try {
    await withApple(
      (request) => answers[Number(request.headers["apns-collapse-id"].slice(2))][0],
      async () => {
        const res = await ask(env, { pushes: answers.map((_, i) => push({ id: `n-${i}` })) });
        assert.deepEqual(res.json.results, answers.map(([, result]) => result));
      },
    );
  } finally {
    console.error = error;
  }
  assert.deepEqual(errors, ["Apple refused the relay's production token: InvalidProviderToken"], "the relay's own trouble is said to its keeper, and names no device");
});

await test("a relay with no key sends nothing, and says which it has", async () => {
  const env = newEnv({ APNS_SANDBOX_KEY: undefined, APNS_SANDBOX_KEY_ID: undefined });
  await withApple(() => 200, async (sent) => {
    const res = await ask(env, { pushes: [push({ env: "sandbox" }), push()] });
    assert.deepEqual(res.json, { results: ["later", "sent"] });
    assert.equal(sent.length, 1);
  });
  const home = await ask(env, undefined, { method: "GET", at: "/" });
  assert.equal(home.status, 200);
  assert.match(home.text, /Apple keys: production yes, sandbox no\./);
  assert.ok(!home.text.includes("PRODKEY123"), "and nothing of the keys themselves");

  // A secret that is not a key's text: nothing is sent, and the keeper is told which.
  const bad = newEnv({ APNS_KEY: "not a key" });
  const errors = [];
  const error = console.error;
  console.error = (line) => errors.push(line);
  try {
    await withApple(() => 200, async (sent) => {
      assert.deepEqual((await ask(bad, { pushes: [push()] })).json, { results: ["later"] });
      assert.equal(sent.length, 0);
    });
  } finally {
    console.error = error;
  }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /production key could not be read/);
});

await test("one device is sent only so much in a minute", async () => {
  const asked = [];
  const env = newEnv({
    DEVICE_RATE: {
      limit: async ({ key }) => {
        asked.push(key);
        return { success: asked.filter((k) => k === key).length <= 2 };
      },
    },
  });
  const other = "ef".repeat(32);
  await withApple(() => 200, async (sent) => {
    const res = await ask(env, { pushes: [push(), push({ id: "n-2" }), push({ id: "n-3" }), push({ to: other })] });
    assert.deepEqual(res.json, { results: ["sent", "sent", "later", "sent"] });
    assert.deepEqual(asked, [ADDRESS, ADDRESS, ADDRESS, other], "counted by the device's address");
    assert.equal(sent.length, 3);
  });
  // A limiter that cannot answer stops nobody.
  const broken = newEnv({ DEVICE_RATE: { limit: async () => Promise.reject(new Error("down")) } });
  await withApple(() => 200, async () => {
    assert.deepEqual((await ask(broken, { pushes: [push()] })).json, { results: ["sent"] });
  });
});

await test("a request that is not notifications is refused whole, with a sentence, and Apple is not asked", async () => {
  const env = newEnv();
  await withApple(() => 200, async (sent) => {
    for (const body of [
      "{",
      {},
      { pushes: [] },
      { pushes: "x" },
      { pushes: [7] },
      { pushes: Array(apns.MOST + 1).fill(push()) },
      { pushes: [push({ to: "AB".repeat(32) })] },
      { pushes: [push({ to: "ab".repeat(31) })] },
      { pushes: [push({ to: `${"ab".repeat(31)}/x` })] },
      { pushes: [push({ env: "staging" })] },
      { pushes: [push({ kind: "edit" })] },
      { pushes: [push({ id: "" })] },
      { pushes: [push({ id: "n".repeat(65) })] },
      { pushes: [push({ id: "n 1" })] },
      { pushes: [push({ key: "0123" })] },
      { pushes: [push({ sealed: "" })] },
      { pushes: [push({ sealed: "not base64!" })] },
      { pushes: [push({ sealed: "A".repeat(4000) })] },
      { pushes: [push(), push({ to: 7 })] },
    ]) {
      const res = await ask(env, body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(typeof res.json.error, "string");
    }
    assert.equal((await ask(env, { pushes: [push({ sealed: "A".repeat(3800) })] })).status, 200, "what fits in Apple's 4096 bytes goes");
    assert.equal((await ask(env, "x".repeat(apns.MOST * 6000 + 1))).status, 413);
    assert.equal((await ask(env, undefined, { method: "GET" })).status, 405);
    assert.equal((await ask(env, { pushes: [push()] }, { at: "/v2/push" })).status, 404);
    assert.equal((await ask(env, {}, { at: "/" })).status, 405);
    assert.equal(sent.length, 1, "only the one that fit was sent");
  });
});

/* ---------- Report ---------- */

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const { name, err } of failures) console.error(`\n${name}\n${err.stack}`);
  process.exit(1);
}
