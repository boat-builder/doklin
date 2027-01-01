// In-memory stand-ins for the two runtime bindings the worker touches: the
// R2 bucket (etags, conditional puts, listings, ranged gets, multipart
// uploads, a bucket lock) and the Workers
// cache (`caches.default`). Shared by cloud-worker/test/run.mjs and
// verify-harness/serve-worker.mjs, so the routes are exercised against one
// contract in both.
import { createHash } from "node:crypto";

/** R2's smallest part of a multipart upload, the last one excepted. */
const MIN_PART_BYTES = 5 * 1024 * 1024;

/** A part's bytes, from whatever `uploadPart` is handed: a stream is read to
 *  its end, as R2 reads a request's body. */
async function bytesOf(value) {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof Blob) return Buffer.from(await value.arrayBuffer());
  const chunks = [];
  for await (const chunk of value) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export class FakeR2 {
  constructor() {
    this.store = new Map(); // key -> {bytes, etag, httpMetadata, customMetadata, uploaded}
    /** Multipart uploads under way: uploadId -> {key, parts: Map(n -> {bytes, etag})}. */
    this.uploads = new Map();
    /** Every call a multipart upload took, in order: `[what, key, n?]`. */
    this.multipartCalls = [];
    this.minPartBytes = MIN_PART_BYTES;
    this.minted = 0;
    /** A bucket lock: a key it answers true for is not deleted. Null: none. */
    this.locked = null;
    /** Every call that counts against an invocation's budget, by name. */
    this.calls = [];
  }

  #record(key, value, opts = {}) {
    const bytes =
      typeof value === "string"
        ? Buffer.from(value, "utf8")
        : value instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(value))
          : Buffer.from(value);
    return {
      bytes,
      etag: createHash("md5").update(bytes).update(key).digest("hex"),
      httpMetadata: opts.httpMetadata ?? {},
      customMetadata: opts.customMetadata ?? {},
      uploaded: new Date(),
    };
  }

  #object(key, rec, range) {
    // A ranged get answers the slice, as R2 does; the metadata stays whole.
    // `suffix` is the last so many bytes.
    const from = range?.suffix !== undefined ? Math.max(0, rec.bytes.length - range.suffix) : (range?.offset ?? 0);
    const bytes = range ? rec.bytes.subarray(from, from + (range.length ?? rec.bytes.length)) : rec.bytes;
    return {
      key,
      etag: rec.etag,
      httpEtag: `"${rec.etag}"`,
      size: rec.bytes.length,
      uploaded: rec.uploaded,
      httpMetadata: rec.httpMetadata,
      customMetadata: rec.customMetadata,
      // A stream, as R2's is: read once.
      body: new Response(new Uint8Array(bytes)).body,
      json: async () => JSON.parse(bytes.toString("utf8")),
      text: async () => bytes.toString("utf8"),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    };
  }

  async put(key, value, opts = {}) {
    const cond = opts.onlyIf;
    if (cond?.etagMatches !== undefined) {
      const existing = this.store.get(key);
      if (!existing || existing.etag !== cond.etagMatches) return null;
    }
    // If-None-Match: "*" — create only when the object is absent.
    if (cond?.etagDoesNotMatch === "*" && this.store.has(key)) return null;
    const rec = this.#record(key, value, opts);
    this.store.set(key, rec);
    return this.#object(key, rec);
  }

  async get(key, opts = {}) {
    const rec = this.store.get(key);
    return rec ? this.#object(key, rec, opts.range) : null;
  }

  async head(key) {
    const rec = this.store.get(key);
    if (!rec) return null;
    const { body, json, text, arrayBuffer, ...meta } = this.#object(key, rec);
    return meta;
  }

  /* ---------- Multipart uploads ---------- */

  // As R2's binding has them: an upload is opened at a key, its parts sent
  // in any order (the same number again replaces the part), and completed
  // with the parts' etags, which makes the object and ends the upload. There
  // is no listing of parts. An upload that was completed or aborted is not
  // there any more: every call on it throws, as R2's does (error 10024).

  async createMultipartUpload(key, opts = {}) {
    const uploadId = `mpu-${(this.minted += 1)}-${createHash("md5").update(key).digest("hex").slice(0, 12)}`;
    this.uploads.set(uploadId, { key, parts: new Map(), httpMetadata: opts.httpMetadata ?? {}, customMetadata: opts.customMetadata ?? {} });
    this.multipartCalls.push(["create", key]);
    return this.resumeMultipartUpload(key, uploadId);
  }

  /** Never checks that the upload exists: R2 says so when it is used. */
  resumeMultipartUpload(key, uploadId) {
    const open = () => {
      const upload = this.uploads.get(uploadId);
      if (!upload || upload.key !== key) throw new Error("uploadPart: The specified multipart upload does not exist. (10024)");
      return upload;
    };
    return {
      key,
      uploadId,
      uploadPart: async (partNumber, value) => {
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) throw new Error("uploadPart: Part number must be between 1 and 10000 (inclusive). (10062)");
        const bytes = await bytesOf(value);
        const upload = open();
        const etag = createHash("md5").update(bytes).digest("hex");
        upload.parts.set(partNumber, { bytes, etag });
        this.calls.push("uploadPart");
        this.multipartCalls.push(["part", key, partNumber]);
        return { partNumber, etag };
      },
      abort: async () => {
        this.calls.push("abort");
        open();
        this.uploads.delete(uploadId);
        this.multipartCalls.push(["abort", key]);
      },
      complete: async (uploadedParts) => {
        const upload = open();
        const parts = [...uploadedParts].sort((a, b) => a.partNumber - b.partNumber).map((p) => {
          const part = upload.parts.get(p.partNumber);
          if (!part || part.etag !== p.etag) throw new Error("completeMultipartUpload: One or more of the specified parts could not be found. (10025)");
          return part;
        });
        if (parts.length === 0) throw new Error("completeMultipartUpload: There was a problem with the multipart upload. (10048)");
        const body = parts.slice(0, -1);
        if (body.some((p) => p.bytes.length !== body[0].bytes.length) || parts[parts.length - 1].bytes.length > (body[0]?.bytes.length ?? Infinity)) {
          throw new Error("completeMultipartUpload: All non-trailing parts must have the same length. (10048)");
        }
        if (body.some((p) => p.bytes.length < this.minPartBytes)) {
          throw new Error("completeMultipartUpload: Your proposed upload is smaller than the minimum allowed object size. (10011)");
        }
        const rec = this.#record(key, Buffer.concat(parts.map((p) => p.bytes)), upload);
        rec.etag = `${createHash("md5").update(parts.map((p) => p.etag).join("")).digest("hex")}-${parts.length}`;
        this.store.set(key, rec);
        this.uploads.delete(uploadId);
        this.multipartCalls.push(["complete", key]);
        return this.#object(key, rec);
      },
    };
  }

  async delete(keys) {
    this.calls.push("delete");
    const all = Array.isArray(keys) ? keys : [keys];
    if (all.length > 1000) throw new Error("delete: at most 1000 keys a call");
    // A bucket lock, as R2 holds one: a key deleted on its own is refused
    // with an error; among several it is passed over without a word.
    const held = this.locked ? all.filter((k) => this.store.has(k) && this.locked(k)) : [];
    if (!Array.isArray(keys) && held.length > 0) throw new Error("delete: The object is locked by the bucket policy. (10069)");
    for (const k of all) if (!held.includes(k)) this.store.delete(k);
  }

  async list({ prefix = "", cursor, delimiter, limit = 1000, startAfter } = {}) {
    this.calls.push("list");
    const keys = [...this.store.keys()].filter((k) => k.startsWith(prefix) && (startAfter === undefined || k > startAfter)).sort();
    if (delimiter) {
      const delimitedPrefixes = [];
      const objects = [];
      for (const k of keys) {
        const rest = k.slice(prefix.length);
        const idx = rest.indexOf(delimiter);
        if (idx >= 0) {
          const p = prefix + rest.slice(0, idx + 1);
          if (!delimitedPrefixes.includes(p)) delimitedPrefixes.push(p);
        } else {
          objects.push(this.#object(k, this.store.get(k)));
        }
      }
      return { objects, delimitedPrefixes, truncated: false };
    }
    // A cursor is where the page before it ended, whatever else is asked.
    const rest = cursor ? keys.filter((k) => k > cursor) : keys;
    const page = rest.slice(0, limit);
    const truncated = limit < rest.length;
    return {
      objects: page.map((k) => this.#object(k, this.store.get(k))),
      truncated,
      cursor: truncated ? page.at(-1) : undefined,
      delimitedPrefixes: [],
    };
  }
}

/** `caches.default`: what the worker put, keyed as it keyed it, and how often a key was served. */
export class FakeCache {
  constructor() {
    this.store = new Map();
    this.puts = [];
    this.hits = 0;
  }

  // A key is a string or a Request, by its URL, as the Workers cache takes either.
  async match(key) {
    const rec = this.store.get(typeof key === "string" ? key : key.url);
    if (!rec) return undefined;
    this.hits += 1;
    return new Response(rec.body, { status: rec.status, headers: rec.headers });
  }

  async put(key, res) {
    this.puts.push(key);
    this.store.set(key, { body: await res.arrayBuffer(), status: res.status, headers: new Headers(res.headers) });
  }
}
