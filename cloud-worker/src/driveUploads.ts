// Uploading to the Drive: an upload is started, its parts sent each as a
// request of their own, and committed. The bytes go straight from the
// request into R2's multipart upload and are never read here, nor hashed:
// the uploader says the SHA-256, and whoever downloads checks it.
//
// *Replacing a file* (docs/drive-plan.md) is decided twice, at the start and
// again at the commit as things stand then, by the one function (`decide`).
// A question is answered 409 with nothing dropped: the same commit with the
// answer in it settles it, no byte sent twice.
//
// Completing the multipart upload and writing the version are two steps. An
// upload is `stored` between them, so a commit cut off there and sent again
// skips R2 and writes its batch; once `done` it answers what it answered.

import { Refusal } from "./commit";
import { remakeAbove, type Remade } from "./driveDeleted";
import {
  ONE_FILE,
  SOMEBODY,
  currentOf,
  driveFailed,
  fileById,
  fileByName,
  fitProblem,
  folderByName,
  folderGuard,
  foldersGuard,
  heldByAnother,
  keepBothName,
  keyOf,
  nameGuard,
  namesFor,
  newDriveFileId,
  newVersionId,
  notFound,
  seenWrite,
  shareByName,
  TOO_MANY_FOLDERS,
  takenRefusal,
  toFile,
  toVersion,
  whereIs,
  type Crumb,
  type DriveCaller,
  type DriveSection,
  type FileRow,
} from "./driveFiles";
import { bucketOf } from "./driveBytes";
import { removeLetGo } from "./driveSweep";
import { pendingWrite, thumbAfter } from "./driveThumbs";
import { textRow } from "./driveTags";
import { extOf } from "./driveTypes";
import type { Env } from "./env";
import { driveKey } from "./layout";
import { DRIVE_PART_BYTES, readDriveLimits, sayBytes } from "./limits";
import { findSuperadmin } from "./members";
import type { DriveCommitted, DriveLimits, DriveUpload } from "./wire";

/** How often a commit goes round when its batch finds things changed under
 *  it: each round answers the question it lost to, or writes. */
const COMMIT_TRIES = 4;

/** What an upload is aimed at: a file, as a new version of it, or a name in
 *  a folder ("" the top). */
export type Claim = { file: string } | { folder: string; name: string };

/** What its uploader says beside it: the SHA-256 when they know it, the
 *  version they mean to replace, and their answers to the questions. */
export type Asked = { sha256?: string; ifRev?: number; force: boolean; keepBoth: boolean; restore: boolean };

type Decided =
  | { kind: "new"; folder: string; trail: Crumb[]; name: string; keptBoth: boolean }
  | { kind: "version"; file: FileRow; restore: (Remade & { name: string }) | null }
  | { kind: "unchanged"; file: FileRow };

const gone = (): Refusal => new Refusal(404, "That upload is gone. Start it again.", { code: "upload_gone" });

/** A time as a sentence to an agent says one, in UTC: the clock, and
 *  whether it is today's or which day's. */
export function sayTime(at: number, now: number): { today: boolean; day: string; clock: string } {
  const iso = new Date(at).toISOString();
  return { today: iso.slice(0, 10) === new Date(now).toISOString().slice(0, 10), day: iso.slice(0, 10), clock: iso.slice(11, 16) };
}

/** A file's path as an agent names it: its section, its folders, its name. */
export const pathIn = (section: DriveSection, trail: readonly Crumb[], name: string): string =>
  // A shared file's one file is at the share's own path.
  section.file !== undefined ? section.name : [section.name, ...trail.map((c) => c.name), name].join("/");

/** A path as a command line takes it: quoted when it holds a space. */
export const quoted = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);

/** The path of a file where it is now. */
async function pathOfFile(db: D1Database, section: DriveSection, file: FileRow): Promise<string> {
  return pathIn(section, (await whereIs(db, section, file.folder))?.trail ?? [], file.name);
}

/** Who can change a limit, as a sentence names them after "its". */
const superadminWords = async (env: Env): Promise<string> => {
  const admin = await findSuperadmin(env);
  return admin ? `superadmin, ${admin.name},` : "superadmin";
};

/** The bytes every section's versions hold: what the cap is checked against. */
const usedBytes = async (db: D1Database): Promise<number> =>
  (await db.prepare("SELECT COALESCE(SUM(bytes), 0) AS used FROM drive_sections").first<number>("used")) ?? 0;

async function fullRefusal(env: Env, db: D1Database, limits: DriveLimits): Promise<Refusal> {
  const used = await usedBytes(db);
  return new Refusal(
    413,
    `This workspace's Drive is full: it holds ${sayBytes(used)} of ${sayBytes(limits.capBytes)}. Its ${await superadminWords(env)} can raise the limit, and files in Recently deleted still count.`,
    { code: "full", used, capBytes: limits.capBytes },
  );
}

/** Why a file of this size is not taken, or null. */
async function sizeProblem(env: Env, limits: DriveLimits, name: string, size: number): Promise<Refusal | null> {
  if (size === 0) return new Refusal(400, `${name} is empty, so there is nothing to upload.`);
  if (size <= limits.maxFileBytes) return null;
  return new Refusal(
    413,
    `${name} is ${sayBytes(size)}. The largest file this workspace's Drive takes is ${sayBytes(limits.maxFileBytes)}; its ${await superadminWords(env)} can change that.`,
    { code: "too_large", size, maxFileBytes: limits.maxFileBytes },
  );
}

/* ---------- Replacing a file ---------- */

/**
 * What an upload would do as things stand: a new file, a new version of one,
 * nothing (the same bytes as its current version), or the question or
 * refusal that answers it. The rows of *Replacing a file*, in their order.
 */
async function decide(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  claim: Claim,
  asked: Asked,
  now: number,
): Promise<Decided | Refusal> {
  const agent = caller.person === null;
  const current = async (file: FileRow): Promise<Record<string, unknown>> => ({
    file: toFile(file, caller),
    current: await currentOf(db, file),
  });

  // A shared file takes a new version of its one file, and nothing else.
  if (section.file !== undefined && asked.keepBoth) return new Refusal(400, ONE_FILE);
  let row: FileRow | null;
  if ("file" in claim) {
    row = await fileById(db, section, caller, claim.file);
    if (!row) return notFound();
  } else {
    const at = await whereIs(db, section, claim.folder);
    if (!at?.live) return notFound();
    row = await fileByName(db, section, caller, claim.folder, claim.name);
    if (!row && section.file !== undefined) return new Refusal(400, ONE_FILE);
    if (!row) {
      const fresh = (name: string, keptBoth: boolean): Decided | Refusal =>
        fitProblem(at.trail, name, "file") ?? { kind: "new", folder: claim.folder, trail: at.trail, name, keptBoth };
      // A folder or a share holds the name: never a new version of it.
      const other = (await folderByName(db, section, claim.folder, claim.name)) ?? (await shareByName(db, section, claim.folder, claim.name));
      if (other && asked.keepBoth) return fresh(await keepBothName(db, section, claim.folder, claim.name), true);
      if (other) return takenRefusal(db, section, claim.folder, claim.name, "here");
      // Row 1.
      if (agent && asked.ifRev !== undefined) {
        return new Refusal(
          404,
          `${pathIn(section, at.trail, claim.name)} is not there: it was moved, renamed or deleted since you got it. Find it with doklin drive ls, or put without --if-rev to make a new file.`,
        );
      }
      return fresh(claim.name, false);
    }
    // Row 2: a person is asked; an agent's path names the file.
    if (!agent && !asked.keepBoth) {
      return new Refusal(409, `A file named ${row.name} is already here.`, { code: "exists", ...(await current(row)) });
    }
  }

  if (asked.keepBoth) {
    const at = await whereIs(db, section, row.folder);
    if (!at?.live) return notFound();
    const name = await keepBothName(db, section, row.folder, row.name);
    return fitProblem(at.trail, name, "file") ?? { kind: "new", folder: row.folder, trail: at.trail, name, keptBoth: true };
  }

  // Row 3.
  if (row.deleted_at !== null) {
    if (!asked.restore) {
      const who = row.deleted_by === null ? SOMEBODY : ((await namesFor(db, [row.deleted_by])).get(row.deleted_by) ?? SOMEBODY);
      return new Refusal(409, `${who} deleted ${row.name}.`, { code: "deleted", ...(await current(row)) });
    }
    // Its restore never needs its folder restored first: the folders above
    // it that are deleted are taken or made again, as any restore's are.
    const to = await remakeAbove(db, section, caller, row.folder, now);
    const taken = to.made === 0 && (await heldByAnother(db, section, to.folder, row.name, row.id));
    const name = taken ? await keepBothName(db, section, to.folder, row.name) : row.name;
    return fitProblem(to.trail, name, "file") ?? { kind: "version", file: row, restore: { ...to, name } };
  }

  // Rows 4 to 9.
  const version: Decided = { kind: "version", file: row, restore: null };
  if (asked.sha256 !== undefined && asked.sha256 === row.sha256) return { kind: "unchanged", file: row };
  if (agent && asked.force) return version;
  if (asked.ifRev === row.n) return version;
  if (!agent) {
    if (asked.ifRev === undefined && (row.by_id === caller.id || (row.seen ?? 0) >= row.n)) return version;
  }
  const told = await currentOf(db, row);
  if (!agent) return new Refusal(409, `${told.byName} uploaded a newer ${row.name}.`, { code: "unseen", file: toFile(row, caller), current: told });
  const path = await pathOfFile(db, section, row);
  const when = sayTime(told.at, now);
  if (asked.ifRev !== undefined) {
    return new Refusal(
      409,
      `${path} moved on: ${told.byName} uploaded version ${told.version} ${when.today ? "" : `on ${when.day} `}at ${when.clock}. Get theirs beside yours (doklin drive get ${quoted(path)} -o <another name>), make your change on it, then put it with --if-rev ${told.version}.`,
      { code: "moved_on", file: toFile(row, caller), current: told },
    );
  }
  return new Refusal(
    409,
    `${path} already exists (version ${told.version}, ${told.byName}, ${when.today ? "today" : when.day} ${when.clock}). Put it again with --if-rev ${told.version} to replace that version, or --force.`,
    { code: "needs_rev", file: toFile(row, caller), current: told },
  );
}

/** What an agent is told when what it sends is what is there (row 4). */
export const unchangedSentence = async (db: D1Database, section: DriveSection, file: FileRow): Promise<string> =>
  `${await pathOfFile(db, section, file)} is already this version (version ${file.n}). Nothing was uploaded.`;

/* ---------- An upload ---------- */

type UploadRow = {
  id: string;
  space_id: string;
  file: string;
  folder: string;
  name: string;
  size: number;
  r2_upload: string;
  by_id: string;
  state: "open" | "stored" | "done";
  answer: string | null;
};

const partsOf = (size: number): number => Math.ceil(size / DRIVE_PART_BYTES);

/** An upload its maker reaches: anybody else's, another section's and a
 *  dropped one are one answer. */
async function uploadOf(db: D1Database, section: DriveSection, caller: DriveCaller, id: string): Promise<UploadRow | null> {
  const row = await db
    .prepare("SELECT id, space_id, file, folder, name, size, r2_upload, by_id, state, answer FROM drive_uploads WHERE id = ?1")
    .bind(id)
    .first<UploadRow>();
  return row && row.space_id === section.space && row.by_id === caller.id ? row : null;
}

/** The section an upload was made in, for its maker alone: an agent names
 *  an upload by its id, and the id says nothing of where. */
export async function uploadSpace(db: D1Database, caller: DriveCaller, id: string): Promise<string | null> {
  return db.prepare("SELECT space_id FROM drive_uploads WHERE id = ?1 AND by_id = ?2").bind(id, caller.id).first<string>("space_id");
}

const receivedRead = (db: D1Database, id: string): D1PreparedStatement =>
  db.prepare("SELECT n FROM drive_parts WHERE upload = ?1 ORDER BY n").bind(id);

const toUpload = (row: Pick<UploadRow, "id" | "file" | "size" | "state">, received: number[]): DriveUpload => ({
  id: row.id,
  file: row.file,
  size: row.size,
  partBytes: DRIVE_PART_BYTES,
  parts: partsOf(row.size),
  received,
  state: row.state,
});

/**
 * What an upload would do, by the checks of *Replacing a file* with what the
 * uploader says, then the size and the cap: a refusal comes before a byte
 * is sent.
 */
async function ready(
  env: Env,
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  claim: Claim,
  size: number,
  asked: Asked,
  now: number,
): Promise<Decided | Refusal> {
  const decided = await decide(db, section, caller, claim, asked, now);
  if (decided instanceof Refusal) return decided;
  const limits = await readDriveLimits(db);
  const unfit = await sizeProblem(env, limits, decided.kind === "new" ? decided.name : decided.file.name, size);
  if (unfit) return unfit;
  if (decided.kind !== "unchanged" && (await usedBytes(db)) + size > limits.capBytes) return fullRefusal(env, db, limits);
  return decided;
}

/** A dry run of an upload's start: what it would make, with nothing made. */
export async function wouldUpload(
  env: Env,
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  claim: Claim,
  size: number,
  asked: Asked,
  now = Date.now(),
): Promise<{ unchanged: FileRow } | { created: boolean; path: string; version: number } | Refusal> {
  const decided = await ready(env, db, section, caller, claim, size, asked, now);
  if (decided instanceof Refusal) return decided;
  if (decided.kind === "unchanged") return { unchanged: decided.file };
  return decided.kind === "new"
    ? { created: true, path: pathIn(section, decided.trail, decided.name), version: 1 }
    : { created: false, path: await pathOfFile(db, section, decided.file), version: decided.file.n + 1 };
}

/**
 * Start an upload: once the checks pass, R2's multipart upload at the key
 * the bytes will stay at. Bytes that are the current version's already
 * start nothing.
 */
export async function startUpload(
  env: Env,
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  claim: Claim,
  size: number,
  asked: Asked,
  now = Date.now(),
  reserved?: string,
): Promise<{ upload: DriveUpload } | { unchanged: FileRow } | Refusal> {
  const decided = await ready(env, db, section, caller, claim, size, asked, now);
  if (decided instanceof Refusal) return decided;
  if (decided.kind === "unchanged") return { unchanged: decided.file };

  // The key is fixed here: the file the upload is aimed at, and its own id.
  // A new file's id is reserved by it from now (*Files in notes*): a start
  // over keeps it while an earlier upload of the same person holds it.
  const aimed = "file" in claim;
  const file =
    decided.kind === "version"
      ? decided.file.id
      : aimed
        ? claim.file
        : reserved !== undefined && (await stillReserved(db, section, caller, reserved))
          ? reserved
          : newDriveFileId();
  const id = newVersionId();
  const multipart = await bucketOf(env).createMultipartUpload(driveKey(`${file}/${id}`));
  await db
    .prepare(
      `INSERT INTO drive_uploads (id, space_id, file, folder, name, size, sha256, r2_upload, by_id, started_at, touched_at, state)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 'open')`,
    )
    .bind(id, section.space, file, aimed ? "" : claim.folder, aimed ? "" : claim.name, size, asked.sha256 ?? null, multipart.uploadId, caller.id, now)
    .run();
  return { upload: toUpload({ id, file, size, state: "open" }, []) };
}

/** Whether `file` is an id one of the caller's uploads in this section
 *  holds for a new file, and no file has it. */
async function stillReserved(db: D1Database, section: DriveSection, caller: DriveCaller, file: string): Promise<boolean> {
  const held = await db
    .prepare(
      `SELECT 1 AS held FROM drive_uploads
       WHERE file = ?1 AND space_id = ?2 AND by_id = ?3 AND name <> ''
         AND NOT EXISTS (SELECT 1 FROM drive_files WHERE id = ?1)`,
    )
    .bind(file, section.space, caller.id)
    .first();
  return held !== null;
}

/** An upload as it stands: `received` is what a resume skips. */
export async function readUpload(db: D1Database, section: DriveSection, caller: DriveCaller, id: string): Promise<DriveUpload | Refusal> {
  const row = await uploadOf(db, section, caller, id);
  if (!row) return gone();
  const { results } = await receivedRead(db, id).all<{ n: number }>();
  return toUpload(row, results.map((r) => r.n));
}

/**
 * One part of an upload, piped from the request into R2. Part `n` (from 1)
 * is exactly a part long, the last one what is left. The same part again
 * replaces it.
 */
export async function putPart(
  env: Env,
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  n: number,
  request: Request,
  now = Date.now(),
): Promise<{ n: number; received: number[] } | Refusal> {
  const row = await uploadOf(db, section, caller, id);
  if (!row) return gone();
  const parts = partsOf(row.size);
  if (!Number.isInteger(n) || n < 1 || n > parts) return new Refusal(400, `This upload has parts 1 to ${parts}.`);
  if (row.state !== "open") {
    // Whole already: a part sent again changes nothing.
    const { results } = await receivedRead(db, id).all<{ n: number }>();
    return { n, received: results.map((r) => r.n) };
  }
  const length = n < parts ? DRIVE_PART_BYTES : row.size - DRIVE_PART_BYTES * (parts - 1);
  if (!request.body || request.headers.get("content-length") !== String(length)) {
    return new Refusal(400, `Part ${n} of this upload is exactly ${length} bytes long, sent with its Content-Length.`);
  }
  const part = await bucketOf(env)
    .resumeMultipartUpload(driveKey(`${row.file}/${row.id}`), row.r2_upload)
    .uploadPart(n, request.body);
  const [, , received] = await db.batch<{ n: number }>([
    db
      .prepare(
        `INSERT INTO drive_parts (upload, n, etag, size) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (upload, n) DO UPDATE SET etag = excluded.etag, size = excluded.size`,
      )
      .bind(id, n, part.etag, length),
    db.prepare("UPDATE drive_uploads SET touched_at = ?2 WHERE id = ?1").bind(id, now),
    receivedRead(db, id),
  ]);
  return { n, received: received.results.map((r) => r.n) };
}

/**
 * Take an upload's bytes out of the bucket once its rows no longer hold
 * them: the multipart upload aborted, or the stored object removed. A
 * removal the bucket refuses is no error: its key stays noted
 * (`drive_leftovers`, written by the batch that let go of the upload).
 */
async function dropBytes(env: Env, db: D1Database, row: Pick<UploadRow, "id" | "file" | "r2_upload" | "state">, now: number): Promise<void> {
  const key = driveKey(`${row.file}/${row.id}`);
  if (row.state !== "open") {
    await removeLetGo(env, db, [{ key, made: now }], true);
    return;
  }
  // An upload R2 holds no more is as good as aborted.
  await bucketOf(env)
    .resumeMultipartUpload(key, row.r2_upload)
    .abort()
    .catch(() => undefined);
}

/** Notes a stored upload's key as left over, in the batch that lets go of
 *  its row: a request cut off before the bucket is asked leaves it found. */
const leftoverNote = (db: D1Database, id: string): D1PreparedStatement =>
  db
    .prepare(
      `INSERT OR REPLACE INTO drive_leftovers (key, made)
       SELECT ?2 || file || '/' || id, touched_at FROM drive_uploads WHERE id = ?1 AND state = 'stored'`,
    )
    .bind(id, driveKey(""));

/** Drop an upload (*Cancel*), its parts with it. One that is not there, is
 *  somebody else's, or became a version already, is left as it is. */
export async function dropUpload(env: Env, db: D1Database, section: DriveSection, caller: DriveCaller, id: string, now = Date.now()): Promise<void> {
  const [, dropped] = await db.batch<Pick<UploadRow, "id" | "file" | "r2_upload" | "state">>([
    leftoverNote(db, id),
    db
      .prepare("DELETE FROM drive_uploads WHERE id = ?1 AND space_id = ?2 AND by_id = ?3 AND state <> 'done' RETURNING id, file, r2_upload, state")
      .bind(id, section.space, caller.id),
  ]);
  const row = dropped.results[0];
  if (!row) return;
  await db.prepare("DELETE FROM drive_parts WHERE upload = ?1").bind(id).run();
  await dropBytes(env, db, row, now);
}

/* ---------- The commit ---------- */

/** A commit's answer: its status, and what it says. */
export type Committed = { status: 200 | 201; body: DriveCommitted };

/** Fails its batch (`stale`) unless the upload is still to become a version. */
const uploadGuard = (db: D1Database, id: string, state: "open" | "stored"): D1PreparedStatement =>
  db
    .prepare(`INSERT INTO guard_fail (stale) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_uploads WHERE id = ?1 AND state = ?2)`)
    .bind(id, state);

const doneWrite = (db: D1Database, id: string, answer: Committed, now: number): D1PreparedStatement[] => [
  db.prepare("DELETE FROM drive_parts WHERE upload = ?1").bind(id),
  db.prepare("UPDATE drive_uploads SET state = 'done', answer = ?2, touched_at = ?3 WHERE id = ?1").bind(id, JSON.stringify(answer), now),
];

/** Has R2 hold the upload whole: its parts made one object, of the size the
 *  upload was started with. A refusal names the parts that are missing. */
async function store(env: Env, db: D1Database, section: DriveSection, caller: DriveCaller, row: UploadRow, now: number): Promise<"stored" | Refusal> {
  const { results } = await db.prepare("SELECT n, etag FROM drive_parts WHERE upload = ?1 ORDER BY n").bind(row.id).all<{ n: number; etag: string }>();
  const have = new Set(results.map((p) => p.n));
  const missing = Array.from({ length: partsOf(row.size) }, (_, i) => i + 1).filter((n) => !have.has(n));
  if (missing.length > 0) {
    return new Refusal(409, `This upload is missing ${missing.length} of its ${partsOf(row.size)} parts. Send them, then commit again.`, {
      code: "parts",
      missing,
    });
  }
  const bucket = bucketOf(env);
  const key = driveKey(`${row.file}/${row.id}`);
  let size: number;
  try {
    size = (await bucket.resumeMultipartUpload(key, row.r2_upload).complete(results.map((p) => ({ partNumber: p.n, etag: p.etag })))).size;
  } catch (e) {
    // A commit cut off after R2 made the object and before the row said so:
    // the multipart upload is no more, and the object is there.
    const made = await bucket.head(key);
    if (!made) throw e;
    size = made.size;
  }
  await db.prepare("UPDATE drive_uploads SET state = 'stored' WHERE id = ?1 AND state = 'open'").bind(row.id).run();
  if (size !== row.size) {
    await dropUpload(env, db, section, caller, row.id, now);
    return new Refusal(400, `This upload arrived as ${size} bytes, not the ${row.size} it was started with, so it was dropped. Upload the file again.`);
  }
  return "stored";
}

/**
 * Commit an upload: the checks again as things stand now, then R2's
 * multipart upload completed, then one batch: the version, the file's row,
 * the section's bytes, the uploader's *seen*, and the upload `done` with its
 * answer. One version however often it is asked: a `done` upload answers
 * what it stored. `claim` is the uploader's answer to a question, when it
 * aims the upload elsewhere (*Replace*).
 */
export async function commitUpload(
  c: { env: Env; ctx: ExecutionContext | undefined },
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  claim: Claim | null,
  asked: Asked,
  now = Date.now(),
): Promise<Committed | Refusal> {
  const env = c.env;
  const sha256 = asked.sha256;
  if (sha256 === undefined) return new Refusal(400, "A commit says the file's SHA-256, which its uploader computed while sending.");

  for (let round = 0; round < COMMIT_TRIES; round += 1) {
    const row = await uploadOf(db, section, caller, id);
    if (!row) return gone();
    if (row.state === "done") return JSON.parse(row.answer ?? "null") as Committed;

    const aimed = claim ?? (row.name === "" ? { file: row.file } : { folder: row.folder, name: row.name });
    const decided = await decide(db, section, caller, aimed, asked, now);
    if (decided instanceof Refusal) return decided;
    const limits = await readDriveLimits(db);
    const unfit = await sizeProblem(env, limits, decided.kind === "new" ? decided.name : decided.file.name, row.size);
    if (unfit) return unfit;

    if (decided.kind === "unchanged") {
      // Nothing is written of the file: the bytes go, and the upload keeps
      // its answer for whoever asks again.
      const answer: Committed = { status: 200, body: { file: toFile(decided.file, caller), created: false, unchanged: true, usedIn: [] } };
      try {
        await db.batch([uploadGuard(db, id, row.state), leftoverNote(db, id), ...doneWrite(db, id, answer, now)]);
      } catch (e) {
        if (driveFailed(e) !== "stale") throw e;
        continue;
      }
      await dropBytes(env, db, row, now);
      return answer;
    }

    if (row.state === "open") {
      const stored = await store(env, db, section, caller, row, now);
      if (stored instanceof Refusal) return stored;
    }

    const stored = `${row.file}/${row.id}`;
    const base = decided.kind === "version" ? decided.file : null;
    // A new file takes the id its bytes are under, unless a file has it.
    const fileId = base
      ? base.id
      : (await db.prepare("SELECT 1 AS held FROM drive_files WHERE id = ?1").bind(row.file).first()) === null
        ? row.file
        : newDriveFileId();
    const n = base ? base.n + 1 : 1;
    const restore = decided.kind === "version" ? decided.restore : null;
    const name = decided.kind === "new" ? decided.name : (restore?.name ?? decided.file.name);
    const placed = base && !restore ? { by: base.placed_by, at: base.placed_at } : { by: caller.id, at: now };
    // Its thumbnail, to be made once the answer is on its way.
    const thumb = pendingWrite(env, db, { space: section.space, file: fileId, version: id, ext: extOf(name), size: row.size }, now);
    const thumbCols = { thumb_state: thumb ? "pending" : null, thumb_small: null, thumb_w: null, thumb_h: null };
    const file: FileRow = {
      space_id: section.space,
      id: fileId,
      folder: decided.kind === "new" ? decided.folder : (restore?.folder ?? decided.file.folder),
      name,
      name_key: keyOf(name),
      ext: extOf(name),
      n,
      version_id: id,
      size: row.size,
      sha256,
      by_id: caller.id,
      at: now,
      created_by: base ? base.created_by : caller.id,
      created_at: base ? base.created_at : now,
      description: base ? base.description : "",
      placed_by: placed.by,
      placed_at: placed.at,
      deleted_at: null,
      deleted_by: null,
      deleted_with: null,
      seen: caller.person === null ? null : n,
      // A new version keeps the file's tags.
      tags: base?.tags ?? null,
      ...thumbCols,
    };
    const answer: Committed = {
      status: base ? 200 : 201,
      body: {
        file: toFile(file, caller),
        version: toVersion({ id, n, size: row.size, sha256, by_id: caller.id, at: now, made_from: null, ...thumbCols }, file.ext),
        created: !base,
        ...(decided.kind === "new" && decided.keptBoth ? { keptBoth: true as const } : {}),
        ...(restore ? { restored: true as const } : {}),
        usedIn: [],
      },
    };

    const writes: D1PreparedStatement[] = base
      ? [
          // The row it was decided over: that version still its newest, and
          // the file where and what it was.
          db
            .prepare(
              `INSERT INTO guard_fail (stale)
               SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files
                                           WHERE space_id = ?1 AND id = ?2 AND n = ?3 AND folder = ?4 AND name = ?5 AND (deleted_at IS NOT NULL) = ?6)`,
            )
            .bind(section.space, fileId, base.n, base.folder, base.name, restore ? 1 : 0),
          db
            .prepare("UPDATE drive_files SET n = ?3, version_id = ?4, size = ?5, sha256 = ?6, by_id = ?7, at = ?8 WHERE space_id = ?1 AND id = ?2")
            .bind(section.space, fileId, n, id, row.size, sha256, caller.id, now),
          // Restored with this version: back where it was, the folders above
          // it taken or made again, under its name or a "Keep both" one.
          ...(restore
            ? [
                ...(restore.made > 0 ? [foldersGuard(db, section, restore.made)] : []),
                ...restore.writes,
                nameGuard(db, section, file.folder, name, fileId),
                db
                  .prepare(
                    `UPDATE drive_files SET folder = ?3, name = ?4, name_key = ?5, ext = ?6, placed_by = ?7, placed_at = ?8,
                            deleted_at = NULL, deleted_by = NULL, deleted_with = NULL
                      WHERE space_id = ?1 AND id = ?2`,
                  )
                  .bind(section.space, fileId, file.folder, name, file.name_key, file.ext, caller.id, now),
                // Under a "Keep both" name, perhaps: what search finds it by.
                textRow(db, section.space, fileId, name, file.description),
              ]
            : []),
        ]
      : [
          ...folderGuard(db, section, file.folder),
          nameGuard(db, section, file.folder, name),
          db
            .prepare(
              `INSERT INTO drive_files (space_id, id, folder, name, name_key, ext, n, version_id, size, sha256, by_id, at,
                                        created_by, created_at, description, placed_by, placed_at)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?10, ?11, ?10, ?11, '', ?10, ?11)`,
            )
            .bind(section.space, fileId, file.folder, name, file.name_key, file.ext, id, row.size, sha256, caller.id, now),
          // What search finds it by: its name, and no description yet.
          textRow(db, section.space, fileId, name, ""),
        ];
    try {
      await db.batch([
        uploadGuard(db, id, "stored"),
        // The cap, against the bytes versions hold: uploads under way do not count.
        db
          .prepare("INSERT INTO guard_fail (full) SELECT 1 WHERE (SELECT COALESCE(SUM(bytes), 0) FROM drive_sections) + ?1 > ?2")
          .bind(row.size, limits.capBytes),
        ...writes,
        db
          .prepare(
            `INSERT INTO drive_versions (space_id, file, n, id, size, sha256, stored, bytes, by_id, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?5, ?8, ?9)`,
          )
          .bind(section.space, fileId, n, id, row.size, sha256, stored, caller.id, now),
        db
          .prepare(
            `INSERT INTO drive_sections (space_id, bytes, files) VALUES (?1, ?2, ?3)
             ON CONFLICT (space_id) DO UPDATE SET bytes = bytes + excluded.bytes, files = files + excluded.files`,
          )
          .bind(section.space, row.size, base ? 0 : 1),
        ...(caller.person === null ? [] : [seenWrite(db, section, caller.person, fileId, n)]),
        ...(thumb ? [thumb] : []),
        ...doneWrite(db, id, answer, now),
      ]);
    } catch (e) {
      const failed = driveFailed(e);
      if (failed === "full") {
        // The cap, or the folders a restore would make past what a section holds.
        return (await usedBytes(db)) + row.size > limits.capBytes ? fullRefusal(env, db, limits) : new Refusal(400, TOO_MANY_FOLDERS);
      }
      if (failed === null) throw e;
      // Something changed under it: the next round answers the question it
      // lost to, with the bytes still held.
      continue;
    }
    if (thumb) await thumbAfter(c, db, { stored, ext: file.ext, size: row.size });
    return answer;
  }
  return new Refusal(503, "The Drive is busy: this upload lost its turn several times. Commit it again.");
}
