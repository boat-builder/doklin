// The worker as a writer of the manifest.
//
// An agent has no engine and no copy of the folder, and neither has a person
// in a browser, so their changes are made here — and made exactly the way a
// Mac makes them: new content goes up as immutable blobs, then the manifest
// is replaced by compare-and-swap on its etag. A Mac cannot tell one of
// these writes from another Mac's, which is the point: its next poll sees a
// new etag and its ordinary cycle applies it (engine/src/cloud/engine.rs,
// `apply_remote`).
//
// What every change here keeps, because that cycle reads it:
//
//   · a new file gets a fresh id and `rev: 1`; a changed one `rev + 1` with
//     its new `hash`, `size` and `mtime`; `by` is whoever changed it;
//   · a move changes `path` and bumps `rev`, and keeps the hash — a Mac
//     renames in place when the bytes did not change;
//   · a delete removes the entry and leaves a tombstone one revision on, so a
//     Mac moves its clean copy to the Trash and keeps an edited one — and
//     takes the file's pages with it, as the engine's does: a page lives as
//     long as its file (manifest.ts);
//   · `seq` goes up by one, and the manifest still passes `validateManifest`
//     — the same check a Mac's PUT goes through;
//   · an address the change adds to the public map is claimed before the
//     manifest is stored, and one it drops is let go after (addresses.ts).
//
// An agent's change is made under the names its person uses (`at`,
// mount.ts): the transaction sees `My files/notes/plan.md`, and what is
// checked and stored is the section's own `notes/plan.md`. A browser names a
// section's paths as the section stores them: its changes are mounted at "".
//
// A lost race is nearly always another device's unrelated write, so the loop
// re-reads and re-applies rather than failing. That is why a caller's own
// precondition (`if-rev`) is checked inside `change`, against the manifest it
// was just handed, and never against the etag.

import { claimAddresses, releaseAddresses, takenError, type Claim } from "./addresses";
import { randomHex, sha256Hex } from "./crypto";
import type { Env } from "./env";
import { MANIFEST_KEY, MAX_FILE_BYTES, MAX_MANIFEST_BYTES, blobKey, manifestMetadata } from "./layout";
import { ChangedIndex, mountedIndex, settled, type FileIndex, type Index } from "./documents";
import { checkChange, validateManifest, type Change, type Manifest, type ManifestFile, type Mount, type PublicEntry, type Tombstone } from "./manifest";
import { shownPath, storedPath, type At } from "./mount";
import { kindOf, noteEtag, spaceOf } from "./spaces";
import { checkedNow, remember, snapshotOf, type Snapshot } from "./workspace";
import type { TagDef } from "../../src/tags";

/** How many times a change is applied before giving up: once, and again
 *  after each of four lost races. */
const ATTEMPTS = 5;

/** A tombstone older than this ages out with whoever writes next — the
 *  engine's `TOMBSTONE_TTL_MS` (engine/src/cloud/engine.rs). Change both. */
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The answer when a change must not be made. `status` is the HTTP status
 *  the route answers with; anything in `extra` rides in the body. */
export class Refusal {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly extra: Record<string, unknown> = {},
  ) {}
}

/**
 * A change, as it is made: on top of the manifest it was handed, which it
 * never alters — that copy is every request's in this isolate (`Snapshot`,
 * workspace.ts). What it writes, moves and removes it holds beside it, in
 * the form the section stores paths, and it answers in the names its caller
 * uses (`at`, mount.ts): a lookup costs what it touches, and nothing is
 * copied until the change is stored (`next`).
 */
export class Tx {
  /** One clock for the whole change, so a document's files move together. */
  readonly now = Date.now();
  private readonly staged = new Map<string, { fid: string; hash: string; bytes: Uint8Array; contentType: string }>();
  private dirty = false;
  /** The files as the change leaves them, as the section stores them. */
  private readonly made: ChangedIndex;
  /** The tombstones it laid or took back, as stored: null for taken back. */
  private readonly buried = new Map<string, Tombstone | null>();
  private pages?: Record<string, Readonly<PublicEntry>>;
  private shares?: Record<string, Readonly<Mount>>;
  private tagList?: { tags: TagDef[] | undefined };
  /** The first path the change put outside the folder its section is at. */
  private outside: string | null = null;
  /** The files under the names the caller uses: which is at a path, what a
   *  folder holds. */
  readonly index: Index;

  constructor(
    private readonly env: Env,
    readonly base: Snapshot,
    /** Who is changing it: what `by` is signed with. */
    readonly by: string,
    private readonly at: At,
  ) {
    this.made = new ChangedIndex(base.index);
    this.index = mountedIndex(this.made, at);
  }

  private get stored(): Manifest {
    return this.base.manifest;
  }

  /** The file `fid` as it is now, under the caller's names, or null. */
  file(fid: string): Readonly<ManifestFile> | null {
    return this.index.file(fid)?.file ?? null;
  }

  /** The tombstone `fid` left, under the caller's names, or null. */
  tombstone(fid: string): Readonly<Tombstone> | null {
    const t = this.buried.has(fid) ? this.buried.get(fid) : this.stored.tombstones?.[fid];
    return t ? { ...t, path: shownPath(this.at, t.path) } : null;
  }

  /** The tombstones this change's signer laid by removing files — not by
   *  moving them to another section — from `since` on, under the caller's
   *  names: what a removal it made a moment ago left. Every tombstone is
   *  looked at, so this is for a removal that found nothing to remove. */
  laidSince(since: number): Tombstone[] {
    const laid: Tombstone[] = [];
    for (const t of Object.values(this.stored.tombstones ?? {})) {
      if (t.by === this.by && (t.ts ?? 0) >= since && t.to === undefined) laid.push({ ...t, path: shownPath(this.at, t.path) });
    }
    return laid;
  }

  /** Whether anything changed. A change that leaves the manifest as it found
   *  it is not written — no new etag, so no Mac wakes up for nothing. */
  get changed(): boolean {
    return this.dirty;
  }

  /** Say the manifest was edited directly: the public map, the mounts. */
  touch(): void {
    this.dirty = true;
  }

  /** The public map, the change's own copy. A page is replaced, never edited
   *  in place: the one it was is the manifest's (`touch` when it changed). */
  get public(): Record<string, Readonly<PublicEntry>> {
    return (this.pages ??= { ...(this.stored.public ?? {}) });
  }

  /** Where the shares in this section sit, under the caller's names: the
   *  change's own copy, each replaced rather than edited (`touch`). */
  get mounts(): Record<string, Readonly<Mount>> {
    if (!this.shares) {
      this.shares = {};
      for (const [id, mount] of Object.entries(this.stored.mounts ?? {})) this.shares[id] = { ...mount, dir: shownPath(this.at, mount.dir) };
    }
    return this.shares;
  }

  /** The workspace's tags. */
  get tags(): readonly TagDef[] | undefined {
    return this.tagList ? this.tagList.tags : this.stored.tags;
  }

  set tags(tags: TagDef[] | undefined) {
    this.tagList = { tags };
    this.dirty = true;
  }

  /** `path`, typed under the caller's names, as the section stores it. */
  private storedAt(path: string): string {
    const stored = storedPath(this.at, path, false);
    if (stored !== null) return stored;
    this.outside ??= path;
    return path;
  }

  /** A file's current content — the blob the manifest names — or null. */
  async read(fid: string): Promise<Uint8Array | null> {
    const file = this.made.file(fid)?.file;
    if (!file) return null;
    const staged = this.staged.get(blobKey(fid, file.hash));
    if (staged) return staged.bytes;
    const obj = await this.env.DATA.get(blobKey(fid, file.hash));
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  }

  async readText(fid: string): Promise<string | null> {
    const bytes = await this.read(fid);
    return bytes === null ? null : new TextDecoder().decode(bytes);
  }

  /**
   * Give a file new content: a new revision of `fid` when it exists, a new
   * file at `path` when it does not. Answers the entry it left in the
   * manifest. Nothing is uploaded yet — the commit does that once the whole
   * change is known to be wanted.
   */
  async write(fid: string, path: string, bytes: Uint8Array, contentType: string): Promise<Readonly<ManifestFile>> {
    const hash = await contentHash(bytes);
    const prev = this.made.file(fid)?.file;
    // The same bytes are not a new revision.
    if (prev && prev.hash === hash) return this.file(fid)!;
    this.staged.set(blobKey(fid, hash), { fid, hash, bytes, contentType });
    this.dirty = true;
    const tombRev = (this.buried.has(fid) ? this.buried.get(fid) : this.stored.tombstones?.[fid])?.rev ?? 0;
    this.made.set(fid, {
      path: prev?.path ?? this.storedAt(path),
      rev: Math.max(prev?.rev ?? 0, tombRev) + 1,
      hash,
      size: bytes.byteLength,
      mtime: this.now,
      by: this.by,
    });
    if (this.buried.get(fid) || this.stored.tombstones?.[fid]) this.buried.set(fid, null);
    return this.file(fid)!;
  }

  /** Move a file. The bytes, and so the hash, stay; so does `mtime`, which
   *  says when the content last changed — a move is not an edit, here or in
   *  the engine's own move (engine.rs, `staged.moves`). Change both. */
  move(fid: string, to: string): void {
    const file = this.made.file(fid)?.file;
    if (!file) return;
    const path = this.storedAt(to);
    if (file.path === path) return;
    this.made.set(fid, { ...file, path, rev: file.rev + 1, by: this.by });
    this.dirty = true;
  }

  /** The addresses this change stopped by removing the files they showed. */
  readonly unpublished: string[] = [];

  /** Delete a file, leaving the tombstone a Mac honours, and stop its pages:
   *  a page lives as long as its file, as the engine keeps it
   *  (`build_manifest`, engine/src/cloud/unit.rs). With `to` it was not
   *  deleted but moved to another section — that space's id, "" for the
   *  shared workspace — which is what a Mac's own move across sections
   *  writes (`Tombstone::to`, engine/src/cloud/manifest.rs); a page that
   *  goes with it is that move's to carry (changes.ts). */
  remove(fid: string, to?: string): void {
    const file = this.made.file(fid)?.file;
    if (!file) return;
    this.made.set(fid, null);
    for (const [slug, page] of Object.entries(this.public)) {
      if (page.file !== fid) continue;
      delete this.public[slug];
      this.unpublished.push(slug);
    }
    this.buried.set(fid, {
      path: file.path,
      rev: file.rev + 1,
      ts: this.now,
      by: this.by,
      ...(to === undefined ? {} : { to }),
    });
    this.dirty = true;
  }

  /** The manifest the change adds up to, as the section stores it — or the
   *  first path it put outside the folder its section is at. The files are
   *  copied here, once, for what is stored is the whole list. */
  next(): { manifest: Manifest; tombstones: { count: number; oldest: number } } | { outside: string } {
    if (this.outside !== null) return { outside: this.outside };
    const was = this.stored;
    const files = { ...was.files };
    for (const [fid, file] of this.made.changes) {
      if (file) files[fid] = file;
      else delete files[fid];
    }
    // A tombstone older than its time ages out with whoever writes next.
    let { count, oldest } = this.base.tombstones;
    const cutoff = this.now - TOMBSTONE_TTL_MS;
    let tombstones = was.tombstones;
    if (this.buried.size > 0 || oldest < cutoff) {
      tombstones = { ...(was.tombstones ?? {}) };
      for (const [fid, t] of this.buried) {
        const had = Object.hasOwn(tombstones, fid);
        if (t) tombstones[fid] = t;
        else delete tombstones[fid];
        count += (t ? 1 : 0) - (had ? 1 : 0);
        if (t) oldest = Math.min(oldest, t.ts);
      }
      if (oldest < cutoff) {
        oldest = Infinity;
        for (const fid of Object.keys(tombstones)) {
          const ts = tombstones[fid].ts ?? 0;
          if (ts < cutoff) {
            delete tombstones[fid];
            count -= 1;
          } else oldest = Math.min(oldest, ts);
        }
      }
    }
    const manifest: Manifest = { ...was, seq: was.seq + 1, files, ...(tombstones === undefined ? {} : { tombstones }) };
    if (this.pages) manifest.public = this.pages as Record<string, PublicEntry>;
    if (this.tagList) {
      if (this.tagList.tags === undefined) delete manifest.tags;
      else manifest.tags = this.tagList.tags;
    }
    if (this.shares) {
      const mounts: Record<string, Mount> = {};
      for (const [id, mount] of Object.entries(this.shares)) {
        const dir = storedPath(this.at, mount.dir, true);
        if (dir === null) return { outside: mount.dir };
        mounts[id] = { ...mount, dir };
      }
      if (was.mounts !== undefined || Object.keys(mounts).length > 0) manifest.mounts = mounts;
    }
    return { manifest, tombstones: { count, oldest } };
  }

  /** What the change touched, for the check a change answers to (manifest.ts). */
  change(next: { manifest: Manifest; tombstones: { count: number } }): Change {
    return {
      files: this.made.changes,
      tombstones: this.buried,
      index: this.made,
      tombstoneCount: next.tombstones.count,
      pages: this.pages !== undefined,
      tags: this.tagList !== undefined,
      mounts: this.shares !== undefined,
    };
  }

  /** The files the change wrote, moved or took away, by id. */
  get touched(): string[] {
    return [...this.made.changes.keys()];
  }

  /** The index of what the change stored, for the version it is now (workspace.ts). */
  settledIndex(files: Readonly<Record<string, ManifestFile>>): FileIndex | ChangedIndex {
    return settled(this.made, files);
  }

  /** The file and the content a staged blob's key names. */
  blobKeyOf(key: string): { fid: string; hash: string } | null {
    const b = this.staged.get(key);
    return b ? { fid: b.fid, hash: b.hash } : null;
  }

  /** The blobs this change needs stored, by key: only what the manifest
   *  ended up naming — a change that wrote a file and then thought better
   *  of it leaves nothing behind. */
  blobs(): Map<string, { bytes: Uint8Array; contentType: string }> {
    return new Map([...this.staged].filter(([, b]) => this.made.file(b.fid)?.file.hash === b.hash));
  }
}

/** What somebody a document is shared with is told when a write of theirs
 *  would leave its section without it. */
export const NOT_YOURS_TO_TAKE =
  "This document is shared with you: only the people of the folder it sits in can move or delete it. You can leave it instead.";

/** Whether a write would take a shared document out of its section by
 *  somebody who cannot open the folder it sits in. `env` is that section's. */
export const takesShared = (env: Env, next: { readonly size: number }): boolean =>
  env.SPACE?.kind === "document" && !env.SPACE.placed && next.size === 0;

/** What the manifest calls a file's content (`hash`): the first 16 hex
 *  digits of its sha256. */
export const contentHash = async (bytes: Uint8Array): Promise<string> => (await sha256Hex(bytes)).slice(0, 16);

/** A fresh file id, as the engine mints one (`random_id("f")`, scan.rs). */
export const newFileId = (): string => `f-${randomHex(6)}`;

/** What a stored change did, for whatever is kept beside the manifest
 *  (search.ts): its files before and after it, in their stored form, and
 *  the files it wrote, moved or took away. */
export type Changes = { before: Index; after: Index; touched: readonly string[] };

/** `wrote` is false when the change left the manifest as it was, or was a
 *  dry run: nothing was stored and `etag` is the manifest's own. `manifest`
 *  is the manifest as this call left it, in its stored form — what `etag`
 *  names when it wrote. `over` is the etag of the manifest the change was
 *  made to: a caller that held that one knows nothing else moved.
 *  `changes` is what it did, when it wrote. */
export type Committed<T> = { value: T; etag: string; over: string; manifest: Manifest; wrote: boolean; changes?: Changes };

/**
 * Apply `change` to the manifest and store the result, or answer why not.
 *
 * `change` is handed a transaction over the manifest as it is right now, and
 * either mutates it and returns a value for the caller, or returns a
 * `Refusal` — in which case nothing is written at all. It may run more than
 * once (a lost race re-reads and re-applies), so it must derive everything
 * from the `Tx` it is given and nothing from an earlier run.
 *
 * With `dryRun` the change is applied and checked and then thrown away: the
 * value says what would have happened. `at` is the folder the space is at,
 * as the caller names paths: the change sees every path under it. `before`
 * is the change's last step, once it is known to be wanted and before
 * anything of it is stored: what is noted of a move (moves.ts). It runs
 * again with an attempt that lost the race, so what it notes is replaced,
 * never added to.
 */
export async function commit<T>(
  env: Env,
  by: string,
  change: (tx: Tx) => Promise<T | Refusal>,
  opts: { dryRun?: boolean; at?: At; before?: (value: T) => Promise<void> } = {},
): Promise<Committed<T> | Refusal> {
  const at: At = opts.at ?? { mount: "" };
  /** Blobs this call created, as opposed to found already stored. */
  const created = new Map<string, { fid: string; hash: string }>();
  const stored = new Set<string>();
  // A blob created for an attempt that then lost the race, or was refused on
  // the way back round, is named by no manifest: take it out again. `live`
  // says whether the manifest in hand names one, so nothing live is ever touched.
  const sweep = async (live: (fid: string, hash: string) => boolean): Promise<void> => {
    const orphans = [...created].filter(([, b]) => !live(b.fid, b.hash)).map(([key]) => key);
    if (orphans.length > 0) await env.DATA.delete(orphans);
  };
  const namedBy =
    (m: Manifest) =>
    (fid: string, hash: string): boolean =>
      Object.hasOwn(m.files, fid) && m.files[fid].hash === hash;

  const inSpace = spaceOf(env) !== "";
  const of = kindOf(env);
  let lastSeen: Manifest | null = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    let snapshot = await snapshotOf(env);
    if (!snapshot) return new Refusal(404, "this domain holds no workspace yet");
    // A manifest this worker did not store is checked whole, once: from then
    // on a change checks only what it changed (manifest.ts, `checkChange`).
    if (!snapshot.checked) {
      if (validateManifest(snapshot.stored, of) !== null) {
        return new Refusal(409, "this workspace's manifest is not one this worker can change — open it in Doklin first");
      }
      snapshot = checkedNow(env, snapshot);
    }
    const parsed = snapshot.manifest;
    lastSeen = parsed;
    const tx = new Tx(env, snapshot, by, at);
    const before = namedBy(parsed);

    const value = await change(tx);
    if (value instanceof Refusal) {
      await sweep(before);
      return value;
    }
    if (!tx.changed) {
      await sweep(before);
      return { value, etag: snapshot.etag, over: snapshot.etag, manifest: parsed, wrote: false };
    }

    const made = tx.next();
    if ("outside" in made) {
      await sweep(before);
      return new Refusal(400, `"${made.outside}" would not be in ${at.mount} — name a place inside ${at.mount}/`);
    }
    const next = made.manifest;
    // The change itself was well-formed — what it adds up to may not be: one
    // file too many, a name that collides, a path too deep.
    const problem = checkChange(parsed, next, tx.change(made), of);
    const body = JSON.stringify(next);
    const blobs = tx.blobs();
    const refusal = problem
      ? new Refusal(409, `that can't be done here: ${problem.error}`)
      : takesShared(env, tx.index)
        ? new Refusal(409, NOT_YOURS_TO_TAKE)
        : body.length > MAX_MANIFEST_BYTES
        ? new Refusal(413, "this workspace's manifest is full — remove some files first")
        : [...blobs.values()].some((b) => b.bytes.byteLength > MAX_FILE_BYTES)
          ? new Refusal(413, "that is too large — a file may be 25 MB")
          : null;
    if (refusal) {
      await sweep(before);
      return refusal;
    }
    if (opts.dryRun) return { value, etag: snapshot.etag, over: snapshot.etag, manifest: next, wrote: false };

    // Only a change to which addresses the map names is the registry's
    // business — an ordinary write asks it nothing.
    let claim: Claim | null = null;
    if (next.public !== parsed.public) {
      const addresses = new Set(Object.keys(parsed.public ?? {}));
      const slugs = Object.keys(next.public ?? {});
      if (slugs.length !== addresses.size || slugs.some((slug) => !addresses.has(slug))) {
        claim = await claimAddresses(env, slugs);
        const refused =
          claim === null && inSpace
            ? new Refusal(503, "this domain's database is not answering — try again in a moment")
            : claim && claim.taken.length > 0
              ? new Refusal(409, takenError(claim.taken).error, { taken: claim.taken })
              : null;
        if (refused) {
          await sweep(before);
          return refused;
        }
      }
    }

    if (opts.before) await opts.before(value);

    // Content first, the manifest last: a manifest must never name a blob
    // that is not there. Content-addressed and create-only, so storing one
    // that is already there is a no-op.
    for (const [key, { bytes, contentType }] of blobs) {
      if (stored.has(key)) continue;
      const put = await env.DATA.put(key, bytes, { httpMetadata: { contentType }, onlyIf: { etagDoesNotMatch: "*" } });
      stored.add(key);
      const b = tx.blobKeyOf(key);
      if (put && b) created.set(key, b);
    }
    const put = await env.DATA.put(MANIFEST_KEY, body, { ...manifestMetadata(), onlyIf: { etagMatches: snapshot.etag } });
    if (put) {
      await sweep(namedBy(next));
      if (claim) await releaseAddresses(env, claim.stale);
      const after = tx.settledIndex(next.files);
      remember(env, put.etag, next, after, made.tombstones);
      await noteEtag(env, put.etag, next);
      const changes = { before: snapshot.index, after, touched: tx.touched };
      return { value, etag: put.etag, over: snapshot.etag, manifest: next, wrote: true, changes };
    }
  }
  await sweep(lastSeen ? namedBy(lastSeen) : () => false);
  return new Refusal(503, "the workspace kept changing underneath this — try again in a moment");
}
