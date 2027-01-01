// The worker as a writer of a section's file list.
//
// An agent has no engine and no copy of the folder, and neither has a person
// in a browser, so their changes are made here — and made exactly the way a
// device makes them: new content goes up as immutable blobs, then the rows
// the change touched are written in one batch, each guarded on the row it
// was made over (files.ts). A device cannot tell one of these writes from
// another device's, which is the point: its next poll sees a new number and
// its ordinary cycle applies the rows that changed
// (engine/src/cloud/unit.rs, `apply_remote`).
//
// What every change here keeps, because that cycle reads it:
//
//   · a new file gets a fresh id and `rev: 1` — one moved here from another
//     section keeps its id and counts on from its revision there; a changed one `rev + 1` with
//     its new `hash`, `size` and `mtime`; `by` is whoever changed it;
//   · a move changes `path` and bumps `rev`, and keeps the hash — a device
//     renames in place when the bytes did not change;
//   · a delete leaves the row gone, one revision on, so a device moves its
//     clean copy to the Trash and keeps an edited one — and takes the
//     file's pages with it, as the engine's does: a page lives as long as
//     its file (manifest.ts);
//   · the section's number goes up by one, and what the change adds up to
//     keeps every rule a device's change is held to (`changeProblem`);
//   · an address the change adds to the pages is one no other section holds.
//
// An agent's change is made under the names its person uses (`at`,
// mount.ts): the transaction sees `My files/notes/plan.md`, and what is
// checked and stored is the section's own `notes/plan.md`. A browser names a
// section's paths as the section stores them: its changes are mounted at "".
//
// A lost race is nearly always another device's unrelated write to another
// file, which no longer stops a change at all: only a write to a row this
// one read does, and then the loop reads again and applies again rather
// than failing. That is why a caller's own precondition (`if-rev`) is
// checked inside `change`, against the list it was just handed.

import { randomHex, sha256Hex } from "./crypto";
import type { Env } from "./env";
import { MAX_FILE_BYTES, MAX_TOMBSTONES, blobKey } from "./layout";
import { ChangedIndex, StoredIndex, mountedIndex, type Index } from "./documents";
import { changeStatements, failedOn, keyOf, overPages, readHead, FileList, storedAnswer, wasOf, type ChangeSet, type Making, type RowChange } from "./files";
import { tellerOf } from "./webhookFiles";
import { TOO_MANY_FILES, changeProblem, type ManifestFile, type Mount, type PublicEntry, type Tombstone } from "./manifest";
import { shownPath, storedPath, type At } from "./mount";
import { documentNameOf, kindOf, spaceOf } from "./spaces";
import { dbOf } from "./workspace";
import type { TagDef } from "../../src/tags";

/** How many times a change is applied before giving up: once, and again
 *  after each of four lost races. */
const ATTEMPTS = 5;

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
 * A change, as it is made: on top of the section's list as this request
 * reads it (files.ts), which it never alters. What it writes, moves and
 * removes it holds beside it, in the form the section stores paths, and it
 * answers in the names its caller uses (`at`, mount.ts): a lookup costs what
 * it touches, and nothing is stored until the change is (`commit`).
 */
export class Tx {
  /** One clock for the whole change, so a document's files move together. */
  readonly now = Date.now();
  private readonly staged = new Map<string, { fid: string; hash: string; bytes: Uint8Array; contentType: string }>();
  private dirty = false;
  /** The files as the change leaves them, as the section stores them. */
  private readonly made: ChangedIndex;
  /** The gone rows it laid or took back, as stored: null for taken back. */
  private readonly buried = new Map<string, Tombstone | null>();
  private pageMap?: { was: Record<string, PublicEntry>; now: Record<string, Readonly<PublicEntry>> };
  private shares?: { was: Record<string, Mount>; now: Record<string, Readonly<Mount>> };
  private tagList?: { tags: TagDef[] | undefined };
  /** The first path the change put outside the folder its section is at. */
  private outside: string | null = null;
  /** The files under the names the caller uses: which is at a path, what a
   *  folder holds. */
  readonly index: Index;
  /** The section's own list, as it was read. */
  readonly base: StoredIndex;

  constructor(
    private readonly env: Env,
    readonly section: FileList,
    /** Who is changing it: what `by` is signed with. */
    readonly by: string,
    private readonly at: At,
  ) {
    this.base = new StoredIndex(section);
    this.made = new ChangedIndex(this.base);
    this.index = mountedIndex(this.made, at);
  }

  /** The file `fid` as it is now, under the caller's names, or null. */
  async file(fid: string): Promise<Readonly<ManifestFile> | null> {
    return (await this.index.file(fid))?.file ?? null;
  }

  /** The gone row `fid` left, as stored, or null. */
  private async buriedAs(fid: string): Promise<Tombstone | null> {
    if (this.buried.has(fid)) return this.buried.get(fid) ?? null;
    const row = await this.section.row(fid);
    return row?.gone ? { path: row.path, rev: row.rev, ts: row.goneAt ?? 0, by: row.by, ...(row.to === null ? {} : { to: row.to }) } : null;
  }

  /** The tombstone `fid` left, under the caller's names, or null. */
  async tombstone(fid: string): Promise<Readonly<Tombstone> | null> {
    const t = await this.buriedAs(fid);
    return t ? { ...t, path: shownPath(this.at, t.path) } : null;
  }

  /** The files this change's signer removed — not moved to another section —
   *  from `since` on, under the caller's names: what a removal it made a
   *  moment ago left. */
  async laidSince(since: number): Promise<Tombstone[]> {
    const rows = await this.section.laid(this.by, since);
    return rows.map((r) => ({ path: shownPath(this.at, r.path), rev: r.rev, ts: r.goneAt ?? 0, by: r.by }));
  }

  /** Whether anything changed. A change that leaves the list as it found
   *  it is not written — no new number, so no device wakes up for nothing. */
  get changed(): boolean {
    return this.dirty;
  }

  /** Say the pages or the mounts were edited directly. */
  touch(): void {
    this.dirty = true;
  }

  /** The section's pages, the change's own copy. A page is replaced, never
   *  edited in place (`touch` when it changed). */
  async pages(): Promise<Record<string, Readonly<PublicEntry>>> {
    if (!this.pageMap) {
      const was = await this.section.pages();
      this.pageMap = { was, now: { ...was } };
    }
    return this.pageMap.now;
  }

  /** Where the shares in this section sit, under the caller's names: the
   *  change's own copy, each replaced rather than edited (`touch`). */
  async mounts(): Promise<Record<string, Readonly<Mount>>> {
    if (!this.shares) {
      const was = await this.section.mounts();
      const now: Record<string, Readonly<Mount>> = {};
      for (const [id, mount] of Object.entries(was)) now[id] = { ...mount, dir: shownPath(this.at, mount.dir) };
      this.shares = { was, now };
    }
    return this.shares.now;
  }

  /** The workspace's tags. */
  get tags(): readonly TagDef[] | undefined {
    return this.tagList ? this.tagList.tags : this.section.head.tags;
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

  /** A file's current content — the blob its row names — or null. */
  async read(fid: string): Promise<Uint8Array | null> {
    const file = (await this.made.file(fid))?.file;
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
   * file at `path` when it does not. Answers the file as it leaves it.
   * Nothing is uploaded yet — the commit does that once the whole change is
   * known to be wanted. `past` is the revision a file that moves here had
   * where it was: it goes on from it, so none of its revisions ever means
   * two things (noteVersions.ts), as the engine's own move has it
   * (`build_manifest`, unit.rs). Change both.
   */
  async write(fid: string, path: string, bytes: Uint8Array, contentType: string, past = 0): Promise<Readonly<ManifestFile>> {
    const hash = await contentHash(bytes);
    const prev = (await this.made.file(fid))?.file;
    // The same bytes are not a new revision.
    if (prev && prev.hash === hash) return (await this.file(fid))!;
    this.staged.set(blobKey(fid, hash), { fid, hash, bytes, contentType });
    this.dirty = true;
    const tomb = prev ? null : await this.buriedAs(fid);
    await this.made.set(fid, {
      path: prev?.path ?? this.storedAt(path),
      rev: Math.max(prev?.rev ?? 0, tomb?.rev ?? 0, past) + 1,
      hash,
      size: bytes.byteLength,
      mtime: this.now,
      by: this.by,
    });
    if (tomb) this.buried.set(fid, null);
    return (await this.file(fid))!;
  }

  /** Move a file. The bytes, and so the hash, stay; so do `mtime` and
   *  `by`, which say when the content last changed and who changed it — a
   *  move is not an edit (a document's Edited and Edited by), here or in
   *  the engine's own move (unit.rs, `staged.moves`). Change both. */
  async move(fid: string, to: string): Promise<void> {
    const file = (await this.made.file(fid))?.file;
    if (!file) return;
    const path = this.storedAt(to);
    if (file.path === path) return;
    await this.made.set(fid, { ...file, path, rev: file.rev + 1 });
    this.dirty = true;
  }

  /** The folders it moved or renamed as folders, by where each was, as the
   *  section stores them. */
  private readonly foldersMoved: string[] = [];

  /** Say everything in the folder `dir` was moved as one (webhookFiles.ts). */
  movedFolder(dir: string): void {
    const stored = storedPath(this.at, dir, true);
    if (stored) this.foldersMoved.push(stored);
  }

  /** The addresses this change stopped by removing the files they showed. */
  readonly unpublished: string[] = [];

  /** Delete a file, leaving the gone row a device honours, and stop its
   *  pages: a page lives as long as its file, as the engine keeps it
   *  (`build_manifest`, engine/src/cloud/unit.rs). With `to` it was not
   *  deleted but moved to another section — that space's id, "" for the
   *  shared workspace — which is what a device's own move across sections
   *  writes (`Tombstone::to`, engine/src/cloud/manifest.rs); a page that
   *  goes with it is that move's to carry (changes.ts). */
  async remove(fid: string, to?: string): Promise<void> {
    const file = (await this.made.file(fid))?.file;
    if (!file) return;
    await this.made.set(fid, null);
    const shown = this.pageMap ? Object.entries(this.pageMap.now).filter(([, p]) => p.file === fid).map(([slug]) => slug) : await this.section.pagesOf([fid]);
    if (shown.length > 0) {
      const pages = await this.pages();
      for (const slug of shown) {
        if (pages[slug]?.file !== fid) continue;
        delete pages[slug];
        this.unpublished.push(slug);
      }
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

  /** The change as the section stores it — or the first path it put outside
   *  the folder its section is at. `quiet`: it is Doklin's own, whoever it is
   *  signed by, and no agent is called about it. */
  async changeSet(quiet = false): Promise<{ set: ChangeSet; pagesNow?: Record<string, Readonly<PublicEntry>> } | { outside: string }> {
    if (this.outside !== null) return { outside: this.outside };
    const fids = [...new Set([...this.made.changes.keys(), ...this.buried.keys()])];
    const before = await this.section.rows(fids);
    const rows: RowChange[] = [];
    const tells = quiet ? undefined : tellerOf(this.by);
    for (const fid of fids) {
      const row = before.get(fid);
      const over = { fid, base: row ? { rev: row.rev, gone: row.gone } : null, ...wasOf(row), ...(tells && { tells }) };
      const file = this.made.changes.get(fid);
      if (file) rows.push({ ...over, now: { file } });
      else {
        const gone = this.buried.get(fid);
        if (gone) rows.push({ ...over, now: { gone } });
      }
    }
    const set: { -readonly [K in keyof ChangeSet]: ChangeSet[K] } = { rows, seen: this.section.seq };
    if (this.pageMap && changedMap(this.pageMap.was, this.pageMap.now)) set.pages = this.pageMap.now;
    if (this.shares) {
      const mounts: Record<string, Mount> = {};
      for (const [id, mount] of Object.entries(this.shares.now)) {
        const dir = storedPath(this.at, mount.dir, true);
        if (dir === null) return { outside: mount.dir };
        mounts[id] = { ...mount, dir };
      }
      if (changedMounts(this.shares.was, mounts)) set.mounts = mounts;
    }
    if (this.tagList) set.tags = this.tagList.tags ?? null;
    if (this.foldersMoved.length > 0) set.folders = this.foldersMoved;
    return { set };
  }

  /** The files the change wrote, moved or took away, by id. */
  get touched(): string[] {
    return [...this.made.changes.keys()];
  }

  /** The files as the change leaves them. */
  get after(): Index {
    return this.made;
  }

  /** The file and the content a staged blob's key names. */
  blobKeyOf(key: string): { fid: string; hash: string } | null {
    const b = this.staged.get(key);
    return b ? { fid: b.fid, hash: b.hash } : null;
  }

  /** The blobs this change needs stored, by key: only what the list ends up
   *  naming — a change that wrote a file and then thought better of it
   *  leaves nothing behind. */
  async blobs(): Promise<Map<string, { bytes: Uint8Array; contentType: string }>> {
    const out = new Map<string, { bytes: Uint8Array; contentType: string }>();
    for (const [key, b] of this.staged) {
      if ((await this.made.file(b.fid))?.file.hash === b.hash) out.set(key, { bytes: b.bytes, contentType: b.contentType });
    }
    return out;
  }
}

/** Whether a map of pages was changed: one replaced, added or taken out. */
const changedMap = (was: Readonly<Record<string, unknown>>, now: Readonly<Record<string, unknown>>): boolean => {
  const keys = Object.keys(now);
  return keys.length !== Object.keys(was).length || keys.some((k) => now[k] !== was[k]);
};

const changedMounts = (was: Readonly<Record<string, Mount>>, now: Readonly<Record<string, Mount>>): boolean => {
  const keys = Object.keys(now);
  return (
    keys.length !== Object.keys(was).length ||
    keys.some((k) => {
      const a = was[k];
      const b = now[k];
      return !a || a.dir !== b.dir || a.rev !== b.rev || a.by !== b.by || a.was !== b.was;
    })
  );
};

/** Whether a change was refused because its section holds all it may. */
export const isFull = (r: Refusal): boolean => r.status === 409 && r.error.endsWith(`: ${TOO_MANY_FILES}`);

/** What somebody a document is shared with is told when a write of theirs
 *  would leave its section without it. */
export const NOT_YOURS_TO_TAKE =
  "This document is shared with you: only the people of the folder it sits in can move or delete it. You can leave it instead.";

/** Whether a write would take a shared document out of its section by
 *  somebody who cannot open the folder it sits in. `env` is that section's. */
export const takesShared = (env: Env, next: { readonly size: number }): boolean =>
  env.SPACE?.kind === "document" && !env.SPACE.placed && next.size === 0;

/** What the list calls a file's content (`hash`): the first 16 hex digits
 *  of its sha256. */
export const contentHash = async (bytes: Uint8Array): Promise<string> => (await sha256Hex(bytes)).slice(0, 16);

/** A fresh file id, as the engine mints one (`random_id("f")`, scan.rs). */
export const newFileId = (): string => `f-${randomHex(6)}`;

/** What a stored change did, for whatever is kept beside the list
 *  (search.ts): its files before and after it, in their stored form, and
 *  the files it wrote, moved or took away. */
export type Changes = { before: Index; after: Index; touched: readonly string[] };

/** `wrote` is false when the change left the list as it was, or was a dry
 *  run: nothing was stored and `seq` is the section's number as it was
 *  read. When it wrote, `seq` is its own number: one who held the list at
 *  `seq - 1` holds it now with this change's files, as nothing else landed
 *  between; `making` when each file it left live was made and by whom,
 *  which the files `Tx` wrote do not say (files.ts, `storedAnswer`). `changes`
 *  is what it did, when it wrote; `tags` Library's tags as it leaves them;
 *  `calls` the agents there is something to call about at once
 *  (`callAfter`, webhooks.ts). */
export type Committed<T> = {
  value: T;
  seq: number;
  wrote: boolean;
  making?: ReadonlyMap<string, Making>;
  changes?: Changes;
  tags?: readonly TagDef[];
  calls?: readonly string[];
};

/** A file a change wrote, as the list holds it once stored: its id, its
 *  entry and its making — what a browser puts in the list it holds
 *  (src/web/workspace.ts, `keep`). */
export const storedAs = (made: Committed<unknown>, fid: string, file: ManifestFile): ManifestFile & { fid: string } => ({
  fid,
  ...file,
  ...made.making?.get(fid),
});

/** The pages a change takes that another section holds. */
export async function takenSlugs(db: D1Database, space: string, was: Readonly<Record<string, unknown>>, now: Readonly<Record<string, unknown>>): Promise<string[]> {
  const fresh = Object.keys(now).filter((slug) => !Object.hasOwn(was, slug));
  if (fresh.length === 0) return [];
  const { results } = await db
    .prepare("SELECT slug FROM pages WHERE slug IN (SELECT value FROM json_each(?1)) AND space_id <> ?2")
    .bind(JSON.stringify(fresh), space)
    .all<{ slug: string }>();
  return results.map((r) => r.slug).sort();
}

/** What a change that names taken addresses is answered with. */
export const takenError = (taken: readonly string[]): { error: string; taken: readonly string[] } => ({
  error:
    taken.length === 1
      ? `the address "${taken[0]}" is already taken on this domain`
      : `these addresses are already taken on this domain: ${taken.join(", ")}`,
  taken,
});

/**
 * Apply `change` to the section's list and store the result, or answer why
 * not.
 *
 * `change` is handed a transaction over the list as it is right now, and
 * either mutates it and returns a value for the caller, or returns a
 * `Refusal` — in which case nothing is written at all. It may run more than
 * once (a lost race reads again and applies again), so it must derive
 * everything from the `Tx` it is given and nothing from an earlier run.
 *
 * With `dryRun` the change is applied and checked and then thrown away: the
 * value says what would have happened. `at` is the folder the space is at,
 * as the caller names paths: the change sees every path under it. `before`
 * is the change's last step, once it is known to be wanted and before
 * anything of it is stored: what is noted of a move (moves.ts). It runs
 * again with an attempt that lost the race, so what it notes is replaced,
 * never added to. `quiet` is for a change that is Doklin's own, whoever it
 * is signed by: the links rewritten around a move, a comment's marker. No
 * agent is called about it (webhookFiles.ts).
 */
export async function commit<T>(
  env: Env,
  by: string,
  change: (tx: Tx) => Promise<T | Refusal>,
  opts: { dryRun?: boolean; at?: At; before?: (value: T) => Promise<void>; quiet?: boolean } = {},
): Promise<Committed<T> | Refusal> {
  const at: At = opts.at ?? { mount: "" };
  const db = await dbOf(env);
  const space = spaceOf(env);
  /** Blobs this call created, as opposed to found already stored. */
  const created = new Map<string, { fid: string; hash: string }>();
  const stored = new Set<string>();
  // A blob created for an attempt that then lost the race, or was refused on
  // the way back round, is named by no row: take it out again. `live` says
  // whether the list in hand names one, so nothing live is ever touched.
  const sweep = async (live: (fid: string, hash: string) => Promise<boolean>): Promise<void> => {
    const orphans: string[] = [];
    for (const [key, b] of created) if (!(await live(b.fid, b.hash))) orphans.push(key);
    if (orphans.length > 0) await env.DATA.delete(orphans);
  };
  const namedBy =
    (index: Index) =>
    async (fid: string, hash: string): Promise<boolean> =>
      (await index.file(fid))?.file.hash === hash;
  const of = kindOf(env);
  let lastSeen: Index | null = null;

  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const head = await readHead(db, space);
    if (!head) return new Refusal(404, "this domain holds no workspace yet");
    const section = new FileList(db, head);
    const tx = new Tx(env, section, by, at);
    const before = namedBy(tx.base);
    lastSeen = tx.base;
    const unchanged = { seq: head.seq, wrote: false, tags: tx.tags };

    const value = await change(tx);
    if (value instanceof Refusal) {
      await sweep(before);
      return value;
    }
    if (!tx.changed) {
      await sweep(before);
      return { value, ...unchanged };
    }
    const made = await tx.changeSet(opts.quiet);
    if ("outside" in made) {
      await sweep(before);
      return new Refusal(400, `"${made.outside}" would not be in ${at.mount} — name a place inside ${at.mount}/`);
    }
    const { set } = made;
    if (set.rows.length === 0 && set.pages === undefined && set.mounts === undefined && set.tags === undefined) {
      await sweep(before);
      return { value, ...unchanged };
    }

    // The change itself was well-formed — what it adds up to may not be: one
    // file too many, a name that collides, a path too deep.
    const problem = await checkSet(tx.after, section, set, of, tx.now);
    const blobs = await tx.blobs();
    const refusal = problem
      ? new Refusal(409, `that can't be done here: ${problem}`)
      : takesShared(env, tx.after)
        ? new Refusal(409, NOT_YOURS_TO_TAKE)
        : [...blobs.values()].some((b) => b.bytes.byteLength > MAX_FILE_BYTES)
          ? new Refusal(413, "that is too large — a file may be 25 MB")
          : null;
    if (refusal) {
      await sweep(before);
      return refusal;
    }
    if (set.pages !== undefined) {
      const taken = await takenSlugs(db, space, (await section.pages()), set.pages);
      if (taken.length > 0) {
        await sweep(before);
        return new Refusal(409, takenError(taken).error, { taken });
      }
    }
    if (opts.dryRun) return { value, ...unchanged, tags: set.tags === undefined ? tx.tags : (set.tags ?? undefined) };

    if (opts.before) await opts.before(value);

    // Content first, the rows last: a row must never name a blob that is
    // not there. Content-addressed and create-only, so storing one that is
    // already there is a no-op.
    for (const [key, { bytes, contentType }] of blobs) {
      if (stored.has(key)) continue;
      const put = await env.DATA.put(key, bytes, { httpMetadata: { contentType }, onlyIf: { etagDoesNotMatch: "*" } });
      stored.add(key);
      const b = tx.blobKeyOf(key);
      if (put && b) created.set(key, b);
    }
    if (of === "document") {
      const name = documentNameOf((await tx.after.all()).map((e) => e.file.path));
      if (name !== null) set.documentName = name;
    }
    const statements = changeStatements(db, head, set, tx.now);
    try {
      const { seq, making, calls } = storedAnswer(await db.batch(statements), set);
      await sweep(namedBy(tx.after));
      const changes = { before: tx.base, after: tx.after, touched: tx.touched };
      return { value, seq, wrote: true, making, changes, calls, tags: set.tags === undefined ? tx.tags : (set.tags ?? undefined) };
    } catch (e) {
      const failed = failedOn(e);
      if (failed === "full") {
        await sweep(before);
        return new Refusal(409, `that can't be done here: ${TOO_MANY_FILES}`);
      }
      // Anything else a guard says is another write landing first: read
      // again and make the change again.
      if (failed === null) throw e;
    }
  }
  await sweep(lastSeen ? namedBy(lastSeen) : async () => false);
  return new Refusal(503, "the workspace kept changing underneath this — try again in a moment");
}

/** What is wrong with what a change adds up to, as a sentence, or null:
 *  `after` is the section's files once it is made. */
export async function checkSet(after: Index, section: FileList, set: ChangeSet, of: ReturnType<typeof kindOf>, now: number): Promise<string | null> {
  const files = new Map<string, ManifestFile>();
  const tombstones = new Map<string, Tombstone>();
  for (const r of set.rows) {
    if ("file" in r.now) files.set(r.fid, r.now.file);
    else tombstones.set(r.fid, r.now.gone);
  }
  const paths = [...files.values()].map((f) => f.path);
  const owners = await after.atAll(paths);
  const owner = new Map(paths.map((p, i) => [keyOf(p), owners[i]?.fid ?? null]));
  let gone = section.head.gone;
  for (const r of set.rows) gone += ("gone" in r.now ? 1 : 0) - (r.base?.gone ? 1 : 0);
  // Over the cap, those past their time are counted out: the change ages them.
  if (gone > MAX_TOMBSTONES) gone -= await section.agedOut(now);
  let pages: Parameters<typeof changeProblem>[0]["pages"];
  if (set.pages !== undefined) {
    const shown = [...new Set(Object.values(set.pages).map((p) => p.file))];
    const found = new Map<string, ManifestFile>();
    for (const e of await after.files(shown)) if (e) found.set(e.fid, e.file);
    pages = { now: set.pages, was: await section.pages(), files: (fid) => found.get(fid) ?? null };
  } else if (overPages(set.rows)) {
    // The pages it leaves as they are, each held to the file the change
    // leaves it showing.
    const stored = await section.pages();
    pages = { now: stored, was: stored, files: (fid) => files.get(fid) ?? null };
  }
  const problem = changeProblem(
    {
      files,
      tombstones,
      owner: (path) => owner.get(keyOf(path)) ?? null,
      size: after.size,
      gone,
      pages,
      ...(set.tags !== undefined ? { tags: { now: set.tags ?? undefined } } : {}),
      ...(set.mounts !== undefined ? { mounts: { now: set.mounts } } : {}),
      ...(of === "document" ? { paths: (await after.all()).map((e) => e.file.path) } : {}),
    },
    of,
  );
  return problem?.error ?? null;
}

