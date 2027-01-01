// The Drive in a browser (docs/drive.md): the worker's Drive routes,
// asked through http.ts, the one module that fetches. What the Mac's engine
// does for its app (engine/src/cloud/drive.rs, drive_uploads.rs) is done here
// for this tab: the same calls, the same refusals by their `code`, and the
// same uploads, in parts, resumed where they stopped.
//
// What a tab cannot do as a Mac does:
//   - Its uploads are this tab's: they stop when it closes, and a new one
//     starts them over (the domain drops what it held after two days).
//   - It keeps no copy of a version itself: the browser does, by the
//     address the version came from. An `<img>` and a `<video>` load a
//     `view` link's address, which needs no sign-in (a browser's cookie
//     counts only on a request this page's own script made, http.ts), and
//     the link is used again while it lasts, by every tab and after a
//     reload, so a file opened again is not downloaded again; a PDF is read
//     by ranges of the version's bytes; a download is the view link's,
//     `?dl=1`, which the browser does not keep.
//   - It hashes what it sends as it sends it, with a SHA-256 of its own
//     (`crypto.subtle.digest` takes a whole buffer, and a file may be 10 GB).

import { createSHA256 } from "hash-wasm";
import type { Drive, Unsubscribe } from "../backend";
import {
  DriveRefused,
  type DriveAim,
  type DriveAt,
  type DriveCommented,
  type DriveCommitted,
  type DriveCounts,
  type DriveDeletedPage,
  type DriveFile,
  type DriveFileAnswer,
  type DriveFileInfo,
  type DriveFolder,
  type DriveFolderAnswer,
  type DriveLink,
  type DriveListing,
  type DrivePlaces,
  type DriveQuestion,
  type DriveSearchAnswer,
  type DriveSource,
  type DriveStorage,
  type DriveTagged,
  type DriveThread,
  type DriveUploaded,
  type DriveUploadJob,
  type DriveVersionsPage,
  type LinksAnswer,
  withinOf,
  zoneHere,
} from "../drive";
import { isoDay, todayHere } from "../docDates";
import { driveLinkUrl } from "../driveLink";
import type { DriveLimits } from "../../cloud-worker/src/wire";
import { GONE } from "../driveWords";
import { Refused, ask, askJson, refused, send, sendBytes, store, stored } from "./http";
import { shareId } from "./workspace";

/** How many parts of one upload go at once (`DRIVE_PARALLEL`, the
 *  contract's; `PARALLEL`, drive_uploads.rs: change both). */
const PARALLEL = 3;
/** How long a view link is used for: less than the six hours it lasts
 *  (`DRIVE_VIEW_LINK_MS`, the worker's), so one in use never runs out. */
const VIEW_LINK_USED_MS = 5 * 3600_000;
/** How long an upload that cannot move waits before it tries again: this
 *  long at first, doubling up to the most (`RETRY`, drive_uploads.rs). */
const RETRY_MS = 5000;
const RETRY_MOST_MS = 60_000;
/** How often the uploads' bytes are told: `TOLD_EVERY_MS`, drive.rs. */
const TOLD_EVERY_MS = 250;

/** `D`: a section's Drive routes. `space` "" is Library. */
const d = (space: string): string => (space ? `/api/spaces/${encodeURIComponent(space)}/drive` : "/api/drive");
const at = (...parts: string[]): string => parts.map(encodeURIComponent).join("/");
const q = (pairs: Record<string, string | number | undefined | null>): string => {
  const said = Object.entries(pairs).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return said.length ? `?${said.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&")}` : "";
};

/** A refusal with a `code` is the Drive's own, thrown whole as one; the
 *  documents' own codes (`stale`, `id_taken`) stay theirs, as the engine
 *  reads them (`drive_failure`, drive.rs). */
function drivesOwn(e: unknown): unknown {
  if (e instanceof Refused && e.status >= 400 && e.status < 500) {
    const code = e.body.code;
    // The worker's one 404 for what is not there or cannot be opened.
    if (e.status === 404 && code === undefined) return new DriveRefused(404, "gone", GONE, e.body);
    if (typeof code === "string" && code !== "stale" && code !== "id_taken") {
      return new DriveRefused(e.status, code, e.message, e.body);
    }
  }
  return e;
}

async function json<T>(method: string, path: string, body?: unknown, again = false): Promise<T> {
  try {
    return await askJson<T>(method, path, body === undefined ? { again } : { body, again });
  } catch (e) {
    throw drivesOwn(e);
  }
}

async function done(method: string, path: string, body?: unknown, again = false): Promise<void> {
  try {
    await ask(method, path, body === undefined ? { again } : { body, again });
  } catch (e) {
    throw drivesOwn(e);
  }
}

/* ---------- Uploads ---------- */

type Started = { id: string; partBytes: number; parts: number };

/** A tab's upload: the job as the app sees it, and what sends it. */
type Job = {
  told: DriveUploadJob;
  blob: File;
  upload: Started | null;
  /** The SHA-256 of the whole file, once it has been read through. */
  sha256: Promise<string> | null;
  /** Bytes the domain holds, by part, and those on their way. */
  landed: Map<number, number>;
  flying: Map<number, number>;
  stop: AbortController | null;
  waitMs: number;
};

const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === "AbortError";

const question = (e: DriveRefused): DriveQuestion => ({
  status: e.status,
  code: e.code,
  error: e.message,
  body: e.body,
});

/** The file read through once, hashed as it goes. */
async function hashOf(file: Blob, signal: AbortSignal): Promise<string> {
  const sha = await createSHA256();
  sha.init();
  const reader = file.stream().getReader();
  for (;;) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException("Dropped.", "AbortError");
    }
    const { done: end, value } = await reader.read();
    if (end) break;
    sha.update(value);
  }
  return sha.digest("hex");
}

class Uploads {
  private jobs: Job[] = [];
  private running = false;
  private told = 0;
  private listeners = new Set<(uploads: DriveUploadJob[]) => void>();
  private landed = new Set<(e: DriveUploaded) => void>();
  private wake: (() => void) | null = null;

  constructor(private readonly root: string) {}

  list(): DriveUploadJob[] {
    return this.jobs.map((job) => ({ ...job.told }));
  }

  onChange(cb: (uploads: DriveUploadJob[]) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  onUploaded(cb: (e: DriveUploaded) => void): Unsubscribe {
    this.landed.add(cb);
    return () => this.landed.delete(cb);
  }

  private tell(now = false): void {
    const t = Date.now();
    if (!now && t - this.told < TOLD_EVERY_MS) return;
    this.told = t;
    const list = this.list();
    for (const cb of this.listeners) cb(list);
  }

  /** Add an upload. `reserve` (a file put into a note) starts it with the
   *  domain first, so the job says the id the new file will have; a
   *  refusal of the start is thrown. */
  async add(source: DriveSource, aim: DriveAim, reserve = false): Promise<DriveUploadJob> {
    if (!(source.handle instanceof File)) throw new Error("That file isn't in this browser.");
    const file = source.handle;
    const job: Job = {
      told: {
        id: `u-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
        space: aim.space,
        file: aim.file,
        folder: aim.file === undefined ? (aim.folder ?? "") : undefined,
        name: aim.name ?? file.name,
        size: file.size,
        ifRev: aim.ifRev,
        keepBoth: aim.keepBoth ?? false,
        restore: aim.restore ?? false,
        state: "waiting",
        sent: 0,
      },
      blob: file,
      upload: null,
      sha256: null,
      landed: new Map(),
      flying: new Map(),
      stop: null,
      waitMs: RETRY_MS,
    };
    if (reserve) {
      if (aim.file !== undefined) throw new Error("Only a new file is reserved an id.");
      await this.start(job);
    }
    this.jobs.push(job);
    this.tell(true);
    this.go();
    return { ...job.told };
  }

  private find(id: string): Job | undefined {
    return this.jobs.find((job) => job.told.id === id);
  }

  picture(id: string): string | null {
    const job = this.find(id);
    // The browser's own word for what the file is: a picture it can show.
    return job && job.blob.type.startsWith("image/") ? URL.createObjectURL(job.blob) : null;
  }

  pause(id: string, paused: boolean): void {
    const job = this.find(id);
    if (!job) return;
    if (paused) {
      job.stop?.abort();
      job.told.state = "paused";
    } else if (job.told.state === "paused") {
      job.told.state = "waiting";
      this.go();
    }
    this.tell(true);
  }

  async cancel(id: string): Promise<void> {
    const job = this.find(id);
    if (!job) return;
    job.stop?.abort();
    this.jobs = this.jobs.filter((j) => j !== job);
    this.tell(true);
    if (job.upload) {
      await done("DELETE", `${d(job.told.space)}/uploads/${at(job.upload.id)}`, undefined, true).catch(() => {});
    }
  }

  answer(id: string, answer: { file?: string; ifRev?: number; keepBoth?: boolean; restore?: boolean }): void {
    const job = this.find(id);
    if (!job) return;
    const t = job.told;
    if (answer.file !== undefined) {
      t.file = answer.file;
      t.folder = undefined;
    }
    if (answer.ifRev !== undefined) t.ifRev = answer.ifRev;
    if (answer.keepBoth) t.keepBoth = true;
    if (answer.restore) t.restore = true;
    t.question = undefined;
    t.error = undefined;
    t.state = "waiting";
    this.tell(true);
    this.go();
  }

  /** The aim as the worker is told it, at the start and at the commit. */
  private aim(job: Job): Record<string, unknown> {
    const t = job.told;
    return {
      ...(t.file !== undefined ? { file: t.file } : { folder: t.folder ?? "", name: t.name }),
      ...(t.ifRev !== undefined ? { ifRev: t.ifRev } : {}),
      ...(t.keepBoth ? { keepBoth: true } : {}),
      ...(t.restore ? { restore: true } : {}),
    };
  }

  /** Send the waiting uploads, one at a time, in the order they came. */
  private go(): void {
    this.wake?.();
    if (this.running) return;
    this.running = true;
    void (async () => {
      try {
        for (;;) {
          const job = this.jobs.find((j) => j.told.state === "waiting" || j.told.state === "uploading");
          if (!job) break;
          await this.send(job);
        }
      } finally {
        this.running = false;
      }
    })();
  }

  private async send(job: Job): Promise<void> {
    const t = job.told;
    t.state = "uploading";
    t.stalled = undefined;
    this.tell(true);
    const stop = new AbortController();
    job.stop = stop;
    try {
      const committed = await this.through(job, stop.signal);
      this.jobs = this.jobs.filter((j) => j !== job);
      this.tell(true);
      for (const cb of this.landed) cb({ root: this.root, job: { ...t }, committed });
    } catch (e) {
      if (isAbort(e)) {
        // Paused or cancelled: what landed stays for the resume.
        if (t.state === "uploading") t.state = "waiting";
      } else if (e instanceof DriveRefused && e.code === "upload_gone") {
        // The domain dropped it: started over, every byte sent again.
        job.upload = null;
        job.landed.clear();
        t.sent = 0;
        t.state = "waiting";
      } else if (e instanceof DriveRefused) {
        t.state = "asking";
        t.question = question(e);
      } else if (e instanceof Refused && e.status >= 400 && e.status < 500 && e.status !== 429) {
        t.state = "failed";
        t.error = e.message;
      } else {
        // Not reached, or asked to wait: it goes on by itself.
        t.stalled = "offline";
        this.tell(true);
        await new Promise<void>((wake) => {
          const timer = setTimeout(wake, job.waitMs);
          this.wake = () => {
            clearTimeout(timer);
            wake();
          };
        });
        this.wake = null;
        job.waitMs = Math.min(job.waitMs * 2, RETRY_MOST_MS);
      }
      this.tell(true);
    } finally {
      job.stop = null;
    }
  }

  /** Start the job's upload with the domain; the file when its bytes are
   *  its current version's already. A new file's id is the job's from its
   *  first start (`reserved`): a start over asks for it again. */
  private async start(job: Job): Promise<DriveFile | null> {
    const t = job.told;
    const answer = await json<{ upload?: Started & { received: number[]; file: string }; unchanged?: boolean; file?: DriveFile }>(
      "POST",
      `${d(t.space)}/uploads`,
      { ...this.aim(job), size: t.size, ...(t.file === undefined && t.reserved !== undefined ? { id: t.reserved } : {}) },
    );
    if (answer.unchanged && answer.file) return answer.file;
    if (!answer.upload) throw new Error("The domain answered something a Doklin worker does not send.");
    job.upload = { id: answer.upload.id, partBytes: answer.upload.partBytes, parts: answer.upload.parts };
    job.landed = new Map((answer.upload.received ?? []).map((n) => [n, this.partLen(job, n)]));
    if (t.file === undefined) t.reserved = answer.upload.file;
    return null;
  }

  /** Start (or find) the upload, send the parts it is missing, commit it. */
  private async through(job: Job, signal: AbortSignal): Promise<DriveCommitted> {
    const t = job.told;
    const D = d(t.space);
    if (!job.sha256) {
      const hashing = hashOf(job.blob, signal);
      job.sha256 = hashing;
      hashing.catch(() => {
        if (job.sha256 === hashing) job.sha256 = null;
      });
    }
    if (job.upload) {
      // A resume: the parts that landed are skipped.
      const { upload } = await json<{ upload: { received: number[] } }>("GET", `${D}/uploads/${at(job.upload.id)}`);
      job.landed = new Map(upload.received.map((n) => [n, this.partLen(job, n)]));
    } else {
      const unchanged = await this.start(job);
      if (unchanged) return { file: unchanged, created: false, unchanged: true, usedIn: [] };
    }
    for (;;) {
      await this.parts(job, signal);
      const sha256 = await job.sha256!;
      try {
        return await json<DriveCommitted>(
          "POST",
          `${D}/uploads/${at(job.upload!.id)}/commit`,
          { sha256, ...this.aim(job) },
          true,
        );
      } catch (e) {
        // Parts that did not land are sent again, and it is committed again.
        if (e instanceof DriveRefused && e.code === "parts" && Array.isArray(e.body.missing)) {
          for (const n of e.body.missing as number[]) job.landed.delete(n);
          continue;
        }
        throw e;
      }
    }
  }

  private partLen(job: Job, n: number): number {
    const { partBytes } = job.upload!;
    return Math.min(partBytes, job.told.size - (n - 1) * partBytes);
  }

  private sum(job: Job): number {
    let bytes = 0;
    for (const n of job.landed.values()) bytes += n;
    for (const n of job.flying.values()) bytes += n;
    return bytes;
  }

  private async parts(job: Job, signal: AbortSignal): Promise<void> {
    const { id, partBytes, parts } = job.upload!;
    const D = d(job.told.space);
    const missing: number[] = [];
    for (let n = 1; n <= parts; n++) if (!job.landed.has(n)) missing.push(n);
    job.told.sent = this.sum(job);
    const worker = async () => {
      for (let n = missing.shift(); n !== undefined; n = missing.shift()) {
        const start = (n - 1) * partBytes;
        const body = job.blob.slice(start, start + this.partLen(job, n));
        const part = n;
        try {
          await sendBytes("PUT", `${D}/uploads/${at(id)}/parts/${part}`, body, {
            signal,
            sent: (bytes) => {
              job.flying.set(part, bytes);
              job.told.sent = this.sum(job);
              this.tell();
            },
          });
        } catch (e) {
          throw drivesOwn(e);
        } finally {
          job.flying.delete(part);
        }
        job.landed.set(part, body.size);
        job.waitMs = RETRY_MS;
        job.told.sent = this.sum(job);
        this.tell();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, missing.length) }, worker));
  }
}

/* ---------- Bytes ---------- */

/** Where this browser keeps the view links it holds, by version. */
const VIEW_LINKS_KEY = "doklin:web:view-links";
type HeldLink = { url: string; until: number };
/** The view links being made now, so a version shown in two places has one. */
const making = new Map<string, Promise<string>>();
/** The larger thumbnails this tab read, by version: a version never changes. */
const previews = new Map<string, Promise<string | null>>();

const versionKey = (a: DriveAt): string => `${a.space}/${a.file}/${a.version}`;

/** The view links this browser holds that are still used. */
function heldLinks(): Record<string, HeldLink> {
  try {
    const all = JSON.parse(stored(VIEW_LINKS_KEY) ?? "{}") as Record<string, HeldLink>;
    return Object.fromEntries(Object.entries(all).filter(([, held]) => held.until > Date.now()));
  } catch {
    return {};
  }
}

async function makeViewLink(a: DriveAt): Promise<string> {
  const { link } = await json<{ link: DriveLink }>("POST", `${d(a.space)}/files/${at(a.file)}/links`, {
    kind: "view",
    version: a.version,
  });
  if (!link.url) throw new Error("The domain answered something a Doklin worker does not send.");
  const held: HeldLink = { url: link.url, until: Date.now() + VIEW_LINK_USED_MS };
  store(VIEW_LINKS_KEY, JSON.stringify({ ...heldLinks(), [versionKey(a)]: held }));
  return link.url;
}

/** The address a version is shown from: the same one while it lasts, which
 *  is what the browser keeps the version's bytes by. */
function viewLink(a: DriveAt): Promise<string> {
  const key = versionKey(a);
  const held = heldLinks()[key];
  if (held) return Promise.resolve(held.url);
  let made = making.get(key);
  if (!made) {
    made = makeViewLink(a).finally(() => making.delete(key));
    making.set(key, made);
  }
  return made;
}

/** Whether something dragged in is a folder, which the Drive does not take. */
const isFolder = (item: DataTransferItem): boolean => {
  const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory: boolean } | null })
    .webkitGetAsEntry?.();
  return entry?.isDirectory === true;
};

/** Whether a drag carries files from outside the page. */
const carriesFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes("Files") === true;

/** `limits`: the Drive's, as the workspace last heard them; `workspace`:
 *  its id, for a file's link. */
export function driveOf(limits: () => DriveLimits | undefined, workspace: () => string): Drive {
  const uploads = new Map<string, Uploads>();
  const uploadsOf = (root: string): Uploads => {
    let held = uploads.get(root);
    if (!held) {
      held = new Uploads(root);
      uploads.set(root, held);
      held.onChange((list) => {
        for (const cb of uploadListeners) cb(root, list);
      });
      held.onUploaded((e) => {
        for (const cb of uploadedListeners) cb(e);
      });
    }
    return held;
  };
  const uploadListeners = new Set<(root: string, list: DriveUploadJob[]) => void>();
  const uploadedListeners = new Set<(e: DriveUploaded) => void>();

  return {
    // This page is its worker's own, so the worker has the Drive (rule 7:
    // a page of another release is refused, and reloaded).
    state: async () => ({ state: "ready", limits: limits() }),
    places: () => json<DrivePlaces>("GET", "/api/drive/places"),
    folders: async (_root, space) => (await json<{ folders: DriveFolder[] }>("GET", `${d(space)}/folders`)).folders,
    list: async (_root, space, folder, after) => {
      const page = await json<DriveListing>("GET", `${d(space)}/list${q({ folder, after })}`);
      return { ...page, folders: page.folders ?? [], files: page.files ?? [], shares: page.shares ?? [] };
    },
    deleted: (_root, space, after) => json<DriveDeletedPage>("GET", `${d(space)}/deleted${q({ after })}`),
    file: (_root, space, id) => json<DriveFileInfo>("GET", `${d(space)}/files/${at(id)}`),
    versions: (_root, space, id, after) =>
      json<DriveVersionsPage>("GET", `${d(space)}/files/${at(id)}/versions${q({ after })}`),
    folderNew: async (_root, space, parent, name) =>
      (await json<{ folder: DriveFolder }>("POST", `${d(space)}/folders`, { parent, name }, true)).folder,
    folderChange: async (_root, space, id, change) =>
      (await json<{ folder: DriveFolder }>("PATCH", `${d(space)}/folders/${at(id)}`, change, true)).folder,
    folderDelete: async (_root, space, id) =>
      (await json<{ deleted: DriveCounts }>("DELETE", `${d(space)}/folders/${at(id)}`, undefined, true)).deleted,
    folderRestore: (_root, space, id) =>
      json<DriveFolderAnswer>("POST", `${d(space)}/folders/${at(id)}/restore`, undefined, true),
    folderMove: async (_root, space, id, to) =>
      (await json<{ folder: DriveFolder }>("POST", `${d(space)}/folders/${at(id)}/move`, { to }, true)).folder,
    fileChange: (_root, space, id, change) => json<DriveFileAnswer>("PATCH", `${d(space)}/files/${at(id)}`, change, true),
    tags: (_root, space, id, set) =>
      json<DriveTagged>("POST", `${d(space)}/files/${at(id)}/tags`, { set, today: isoDay(todayHere()) }, true),
    search: (_root, asked) => {
      const where = (asked.where ?? []).map((w) => `&where=${encodeURIComponent(w)}`).join("");
      const said = q({
        q: asked.q,
        kind: asked.kind,
        type: asked.type,
        sort: asked.sort,
        limit: asked.limit,
        after: asked.after,
        today: isoDay(todayHere()),
        zone: zoneHere(),
      });
      // Library's top is `in=`, said even when empty.
      const within = asked.within ? `&in=${encodeURIComponent(withinOf(asked.within))}` : "";
      return json<DriveSearchAnswer>("GET", `/api/drive/search${said}${where}${within}`);
    },
    renameTag: (_root, from, to, value) =>
      done("POST", "/api/drive/tags/rename", value ? { name: from, to, value: value[0], toValue: value[1] } : { name: from, to }, true),
    linksWords: (_root, space, file, from, to, after) =>
      json<LinksAnswer>("POST", `${d(space)}/links/words`, after === undefined ? { file, from, to } : { file, from, to, after }, true),
    // Made from what this page knows, asking nobody: the link is an
    // address, never access (`cloud_drive_copy_link`, engine/src/cloud/drive.rs).
    copyLink: async (_root, space, id, version) =>
      driveLinkUrl({ domain: location.host, workspace: workspace(), space, file: id, version: version ?? null }),
    fileDelete: async (_root, space, id) =>
      (await json<DriveFileAnswer>("DELETE", `${d(space)}/files/${at(id)}`, undefined, true)).file,
    fileRestore: (_root, space, id) => json<DriveFileAnswer>("POST", `${d(space)}/files/${at(id)}/restore`, undefined, true),
    fileMove: async (_root, space, id, to) =>
      (await json<DriveFileAnswer>("POST", `${d(space)}/files/${at(id)}/move`, { to }, true)).file,
    makeCurrent: async (_root, space, id, version, ifRev) =>
      (await json<DriveFileAnswer>("POST", `${d(space)}/files/${at(id)}/current`, { version, ifRev }, true)).file,
    seen: (_root, space, file, version) => done("POST", `${d(space)}/seen`, { file, version }, true),
    comments: async (_root, space, file) =>
      (await json<{ threads: DriveThread[] }>("GET", `${d(space)}/files/${at(file)}/comments`)).threads,
    comment: (_root, space, file, body, opts) =>
      json<DriveCommented>(
        "POST",
        `${d(space)}/files/${at(file)}/comments`,
        {
          body,
          ...(opts?.thread ? { thread: opts.thread } : {}),
          ...(opts?.people?.length ? { people: opts.people } : {}),
        },
        true,
      ),
    resolveThread: async (_root, space, thread, resolved) =>
      (await json<{ thread: DriveThread }>("POST", `${d(space)}/comments/${at(thread)}`, { resolved }, true)).thread,
    removeThread: (_root, space, thread) => done("DELETE", `${d(space)}/comments/${at(thread)}`, undefined, true),
    storage: () => json<DriveStorage>("GET", "/api/drive/storage"),
    setLimits: async (_root, limits) =>
      (await json<{ limits: { drive: DriveLimits } }>("PUT", "/api/settings/drive", limits, true)).limits.drive,

    async share(_root, parent, item, members) {
      for (let tries = 0; ; tries += 1) {
        try {
          await json("POST", "/api/spaces", { id: shareId(), kind: "drive", parent, item, members });
          return;
        } catch (e) {
          if (!(e instanceof Refused && e.body.code === "id_taken") || tries >= 2) throw e;
        }
      }
    },
    shareMember: (_root, id, memberId, add) =>
      done(add ? "PUT" : "DELETE", `/api/spaces/${at(id)}/members/${at(memberId)}`, undefined, true),
    shareRename: (_root, id, name) => done("PATCH", `/api/spaces/${at(id)}`, { name }, true),
    sharePlace: (_root, id, to) => done("PATCH", `/api/spaces/${at(id)}`, { folder: to.folder, parent: to.space }, true),
    async shareDelete(_root, id) {
      // One that holds nothing is erased a request's worth at a time.
      for (let remaining = true; remaining; ) {
        const round = await json<{ kept?: boolean; remaining?: boolean }>("DELETE", `/api/spaces/${at(id)}`, undefined, true);
        remaining = round.kept !== true && round.remaining === true;
      }
    },
    shareRestore: (_root, id) => done("POST", `/api/spaces/${at(id)}/restore`, undefined, true),

    uploads: async (root) => uploadsOf(root).list(),
    onUploads(cb) {
      uploadListeners.add(cb);
      return () => uploadListeners.delete(cb);
    },
    onUploaded(cb) {
      uploadedListeners.add(cb);
      return () => uploadedListeners.delete(cb);
    },
    upload: (root, source, aim, reserve) => uploadsOf(root).add(source, aim, reserve),
    pause: async (root, id, paused) => uploadsOf(root).pause(id, paused),
    cancel: (root, id) => uploadsOf(root).cancel(id),
    answer: async (root, id, answer) => uploadsOf(root).answer(id, answer),
    uploadPicture: async (root, id) => uploadsOf(root).picture(id),
    pickFiles: () =>
      new Promise((chosen) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = true;
        input.addEventListener("change", () => {
          const files = [...(input.files ?? [])];
          chosen(files.length ? files.map((f) => ({ name: f.name, size: f.size, handle: f })) : null);
        });
        input.addEventListener("cancel", () => chosen(null));
        input.click();
      }),
    held: async (_root, file) => ({ name: file.name, size: file.size, handle: file }),
    onDrag(cb) {
      // The page's own drags (a tab, a row of the tree) carry no files.
      let inside = 0;
      const enter = (e: DragEvent) => {
        if (!carriesFiles(e)) return;
        inside += 1;
      };
      const over = (e: DragEvent) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        cb({ type: "over", x: e.clientX, y: e.clientY });
      };
      const leave = (e: DragEvent) => {
        if (!carriesFiles(e)) return;
        inside = Math.max(0, inside - 1);
        if (inside === 0) cb({ type: "leave" });
      };
      const drop = (e: DragEvent) => {
        if (!carriesFiles(e) || !e.dataTransfer) return;
        e.preventDefault();
        inside = 0;
        const items = [...e.dataTransfer.items].filter((item) => item.kind === "file");
        const folders = items.filter(isFolder).length;
        const files = items
          .filter((item) => !isFolder(item))
          .map((item) => item.getAsFile())
          .filter((f): f is File => f !== null);
        cb({
          type: "drop",
          x: e.clientX,
          y: e.clientY,
          sources: files.map((f) => ({ name: f.name, size: f.size, handle: f })),
          folders,
        });
      };
      document.addEventListener("dragenter", enter);
      document.addEventListener("dragover", over);
      document.addEventListener("dragleave", leave);
      document.addEventListener("drop", drop);
      return () => {
        document.removeEventListener("dragenter", enter);
        document.removeEventListener("dragover", over);
        document.removeEventListener("dragleave", leave);
        document.removeEventListener("drop", drop);
      };
    },

    show: async (_root, a) => ({ url: await viewLink(a), size: 0 }),
    // The worker serves a page's view link as the page, under its sandbox.
    page: (_root, a) => viewLink(a),
    async read(_root, a, start, end) {
      let res: Response;
      try {
        res = await ask("GET", `${d(a.space)}/files/${at(a.file)}/bytes${q({ v: a.version })}`, {
          headers: { range: `bytes=${start}-${Math.max(start, end - 1)}` },
        });
      } catch (e) {
        throw drivesOwn(e);
      }
      return new Uint8Array(await res.arrayBuffer());
    },
    preview(_root, space, id, version) {
      const key = `${space}/${id}/${version}`;
      let held = previews.get(key);
      if (!held) {
        held = (async () => {
          const res = await send("GET", `${d(space)}/files/${at(id)}/preview${q({ v: version })}`);
          if (res.status === 404) return null;
          if (!res.ok) throw drivesOwn(await refused(res));
          return URL.createObjectURL(await res.blob());
        })();
        held.catch(() => previews.delete(key));
        previews.set(key, held);
      }
      return held;
    },
    // A tab keeps no copy: nothing arrives before it is shown.
    onLoading: () => () => {},
    async download(_root, a) {
      const url = new URL(await viewLink(a));
      url.searchParams.set("dl", "1");
      const link = document.createElement("a");
      link.href = url.toString();
      link.download = a.name;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      return true;
    },
  };
}
