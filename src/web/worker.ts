// The domain's worker updating itself, walked through its steps from this
// page (cloud-worker/src/update.ts). The steps, and what is checked between
// them, are the ones engine/src/cloud/worker.rs walks from a Mac or an
// iPhone — read that file's top for why each is there. Change both.
//
// This page is the old release's. Once everyone is switched to the new
// worker, its next request is refused as being of another release, and the
// page offers to reload into the new one, keeping what waits (start.tsx).
// So the last step — each section's file list into the domain's database —
// is the new page's: the worker says it is left (`moving`), the card offers
// to finish, and the update's first step answers `finish`.

import type { WorkerAnswer } from "../../cloud-worker/src/wire";
import type { WorkerProgress } from "../cloud";
import { Refused, Unreachable, askJson, send } from "./http";

/** How many of the release's files are on their way at once. */
const AT_ONCE = 3;
/** How many times a step is asked when asking again may help. */
const TRIES = 5;

/** How long an update waits, and for what (`Patience`, worker.rs). */
export type Patience = {
  /** How long the new version is given to answer as it should, and then
   *  the domain to answer as the new version… */
  checkForMs: number;
  /** …and how often each is asked. */
  checkEveryMs: number;
  /** The first wait before a step is asked again; each after doubles. */
  againAfterMs: number;
};
export const PATIENCE: Patience = { checkForMs: 45_000, checkEveryMs: 1500, againAfterMs: 1000 };

type Started =
  | { phase: "current" }
  | { phase: "finish"; left: number }
  | { phase: "files"; worker: number; files: string[] }
  | { phase: "staged"; worker: number; header: string };
type Staged = { worker: number; header: string };

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Whether asking again may help: the domain, Cloudflare or GitHub couldn't
 *  just now, or Cloudflare cut the request short. */
const mayAgain = (e: unknown): boolean =>
  e instanceof Unreachable || (e instanceof Refused && (e.cutOff || e.status === 429 || e.status === 502 || e.status === 503));

/** Ask until the answer is one that asking again won't change. */
async function again<T>(patience: Patience, ask: () => Promise<T>): Promise<T> {
  let wait = patience.againAfterMs;
  for (let tries = 1; ; tries++) {
    try {
      return await ask();
    } catch (e) {
      if (tries >= TRIES || !mayAgain(e)) throw e;
      const slowed = e instanceof Refused && e.status === 429 ? Math.min(30, Math.max(1, e.retryAfter ?? 1)) * 1000 : wait;
      await pause(slowed);
      wait *= 2;
    }
  }
}


/** `/api/meta` of the version `header` reaches — or, with none, of whichever
 *  answers: its WORKER_VERSION and database schema, or what it answered.
 *  It says nothing of which release this page is: a new worker refuses
 *  this page, and that is no answer about the worker. */
async function metaOf(header: string | null): Promise<{ version: number; d1: number | null } | string> {
  let res: Response;
  try {
    res = await send("GET", "/api/meta", {
      sayRelease: false,
      headers: header === null ? {} : { "cloudflare-workers-version-overrides": header },
    });
  } catch {
    return "it couldn't be reached";
  }
  const body = (await res.json().catch(() => null)) as { version?: unknown; d1?: unknown; error?: unknown } | null;
  if (!res.ok) return typeof body?.error === "string" ? `it answered ${res.status}: ${body.error}` : `it answered ${res.status}`;
  if (typeof body?.version !== "number") return "it answered something that isn't Doklin's worker";
  return { version: body.version, d1: typeof body.d1 === "number" ? body.d1 : null };
}

/** Walk the domain's worker through an update to the latest release, and
 *  answer its status after: switched, failed, or nothing newer. */
export async function updateWorker(onProgress: (p: WorkerProgress) => void, patience: Patience = PATIENCE): Promise<WorkerAnswer> {
  const step = <T>(path: string, body: unknown = {}): Promise<T> =>
    again(patience, () => askJson<T>("POST", `/api/worker/${path}`, { body }));
  const before = await again(patience, () => askJson<WorkerAnswer>("GET", "/api/worker"));
  const started = await step<Started>("update");
  if (started.phase === "current") return before;
  if (started.phase === "finish") {
    // One section's list a request, until none is left; a worker that stops
    // getting there is left to the next update to finish.
    let left = started.left;
    for (let stalled = 0; left > 0; ) {
      onProgress({ step: "finish", done: started.left - Math.min(left, started.left), total: started.left });
      const now = (await step<{ left: number }>("update/finish")).left;
      stalled = now < left ? 0 : stalled + 1;
      if (stalled >= TRIES) throw new Error("The domain's file lists didn't finish moving into its database. Press Update again to finish them.");
      left = now;
    }
    return again(patience, () => askJson<WorkerAnswer>("GET", "/api/worker"));
  }
  let worker = started.worker;
  let header: string;
  let total = 3;
  if (started.phase === "staged") {
    header = started.header;
    onProgress({ step: "check", done: 1, total });
  } else {
    const files = started.files;
    total = files.length + 3;
    onProgress({ step: files.length > 0 ? "files" : "stage", done: 0, total });
    let done = 0;
    let next = 0;
    const sender = async (): Promise<void> => {
      while (next < files.length) {
        const hash = files[next++];
        await step("update/file", { hash });
        done += 1;
        onProgress({ step: done < files.length ? "files" : "stage", done, total });
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, files.length) }, sender));
    const staged = await step<Staged>("update/stage");
    worker = Math.max(worker, staged.worker);
    header = staged.header;
    onProgress({ step: "check", done: total - 2, total });
  }

  // Asked by its id alone, until it answers as the release's worker.
  const deadline = Date.now() + patience.checkForMs;
  for (;;) {
    const said = await metaOf(header);
    let why: string;
    if (typeof said === "string") why = said;
    else if (said.version !== worker) why = `v${said.version} answered in its place`;
    else if (said.d1 === null) why = "its database didn't answer";
    else break;
    if (Date.now() >= deadline) {
      const sentence = `The new worker (v${worker}) didn't answer as it should — ${why}. The domain keeps v${before.version}; try the update again later.`;
      await step<WorkerAnswer>("update/switch", { ok: false, why: sentence });
      throw new Error(sentence);
    }
    await pause(patience.checkEveryMs);
  }

  onProgress({ step: "switch", done: total - 1, total });
  const switched = await step<WorkerAnswer>("update/switch", { ok: true });
  // Every request goes to it once Cloudflare has the deployment everywhere.
  const settled = Date.now() + patience.checkForMs;
  while (Date.now() < settled) {
    const said = await metaOf(null);
    if (typeof said !== "string" && said.version === worker) break;
    await pause(patience.checkEveryMs);
  }
  onProgress({ step: "done", done: total, total });
  // Refused as of another release now: the page offers to reload.
  void send("GET", "/api/worker").catch(() => {});
  return switched;
}
