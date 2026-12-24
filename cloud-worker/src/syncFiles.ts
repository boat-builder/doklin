// A section's file list, as a device syncs it.
//
//   GET  /api/files?since=N[&after=c]   the rows changed since the number N
//   POST /api/files                     a change: rows, each over the one it was made to
//
// (and the same under /api/spaces/<id>/ for a space.)
//
// A device keeps the number of the last change it has (`seq`). It asks for
// the rows changed since: every row whose number is greater, a file as it is
// now or a gone one with when and where it went, a page of them at a time
// (`PAGE_ROWS`, files.ts) in the order they changed; `next` says where the
// next page starts. The last page says the number it is all current at, and
// — when they changed since too — the section's pages, its mounts and, for
// Library, the workspace's tags, each whole. With `whole` the answer is
// every row the list holds: a device that had nothing (`since=0`), whose
// number is older than the oldest delete the list still keeps (`horizon`,
// thirty days), or above the list's own number (a list made again), takes
// what it holds and the list does not name as gone.
// That can begin on any page: one that says it, where earlier ones did not,
// started the list over, and what came before it still stands.
//
// A change names each row it writes over the row the device last read
// (`base`: its revision and whether it was gone; null for a file it never
// saw) and the number it read the section at (`seen`), and is stored only if
// every row is still as it was read and no page, mount or tag changed since
// the number (files.ts, `changeStatements`). A row read live is still live at
// that revision; one read gone, or never seen, is still not live — gone or
// let go of, which each side does by its own clock. Anything else answers 409
// `stale`, and the device reads again and makes its change again over what
// it reads, as it does for a write it lost a race with. Rows nobody touched
// stop nothing: another device's write to another file is no lost race. The
// answer is the change's own number — the device holds the list at it when
// it held it at the number before — and the making of each file it left
// live, which only the domain can say (files.ts, `made`).
//
// The wire is the engine's (engine/src/cloud/remote.rs) and the browser's
// (src/web/workspace.ts): change all three.

import { NOT_YOURS_TO_TAKE, checkSet, takenError, takenSlugs, takesShared } from "./commit";
import { ChangedIndex, StoredIndex } from "./documents";
import type { Env } from "./env";
import {
  changeStatements,
  failedOn,
  FileList,
  overPages,
  readHead,
  readList,
  storedAnswer,
  wasOf,
  wireRow,
  type ChangeSet,
  type Head,
  type RowChange,
} from "./files";
import { json } from "./http";
import { ID_RE, MAX_CHANGE_BYTES } from "./layout";
import { TOO_MANY_FILES, rowProblem, type ManifestFile, type Tombstone } from "./manifest";
import { documentNameOf, kindOf, spaceOf } from "./spaces";
import type { FilesAnswer, FilesStored } from "./wire";
import { dbOf } from "./workspace";

const notBound = (): Response => json({ error: "not bound" }, 404);

/** A page's cursor, `[w]<seq>:<fid>`: where the next page starts, and
 *  whether it is one of a whole list's. */
type Cursor = { whole: boolean; seq: number; fid: string };

function cursorOf(raw: string | null): Cursor | null | "bad" {
  if (raw === null) return null;
  const m = /^(w?)(\d+):(.+)$/.exec(raw);
  if (!m || !ID_RE.test(m[3])) return "bad";
  return { whole: m[1] === "w", seq: Number(m[2]), fid: m[3] };
}

const wholeNumber = (raw: string | null): number | null => {
  if (raw === null) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** What a space's list is read behind: the gate's statement, sent in the
 *  same trip to the database as the read, and whether its answer lets the
 *  caller in. Nothing read is answered before it has. */
export type Gate = { statement: D1PreparedStatement; lets: (answer: D1Result) => boolean };

/** A page of a section's list as a device reads it — in one trip to the
 *  database, the gate's included, whenever the device's number says what
 *  to read (`readList`, files.ts). */
export async function getFiles(db: D1Database, space: string, url: URL, gate?: Gate): Promise<Response> {
  const since = wholeNumber(url.searchParams.get("since"));
  const after = cursorOf(url.searchParams.get("after"));
  if (since === null || after === "bad") return json({ error: "since is the number of the last change a device has, and after a page's next" }, 400);
  // A whole list read from where its last page ended; one that becomes
  // whole between two pages starts over.
  const from = (whole: boolean) => (after && after.whole === whole ? { seq: after.seq, fid: after.fid } : null);
  // Whether the read is whole is the section's row's to say, which comes in
  // the same trip as the rows: it is taken to be what the device asked for,
  // and when the row says otherwise the rows are read again.
  let whole = since === 0 || after?.whole === true;
  const first = await readList(db, space, whole ? 0 : since, from(whole), gate?.statement);
  if (gate && !(first.led && gate.lets(first.led))) return json({ error: "not found" }, 404);
  let { read } = first;
  if (!read.head) return notBound();
  // Past the list's own number, the device read another list than this one
  // — a domain wiped and bound again: it reads this one whole.
  const wholeBy = (head: Head) => since === 0 || since < head.horizon || since > head.seq;
  if (wholeBy(read.head) !== whole) {
    whole = !whole;
    ({ read } = await readList(db, space, whole ? 0 : since, from(whole)));
    if (!read.head) return notBound();
  }
  const head = read.head;
  const answer: FilesAnswer = { files: read.page.rows.map(wireRow), ...(whole ? { whole: true as const } : {}) };
  if (read.page.more) return json({ ...answer, next: `${whole ? "w" : ""}${read.page.more.seq}:${read.page.more.fid}` });
  answer.seq = head.seq;
  answer.name = head.name;
  if (read.pages) answer.pages = read.pages;
  if (read.mounts) answer.mounts = read.mounts;
  if (head.space === "" && (whole || head.tagsSeq > since)) answer.tags = head.tags ?? null;
  return json(answer);
}

/** The bytes as a JSON object, or null when they are not one. */
function jsonObjectOf(bytes: ArrayBuffer): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A row as a change sends it: a file or a gone one, as `GET` answers them,
 *  without its number, over `base`. `hand` says a person did it in Doklin,
 *  rather than another program or an agent to the files of that device: only
 *  then are agents called about it (webhookFiles.ts). */
function rowChangeOf(raw: unknown): RowChange | string {
  if (raw === null || typeof raw !== "object") return "each file is an object";
  const r = raw as Record<string, unknown>;
  const fid = typeof r.id === "string" ? r.id : "";
  if (!ID_RE.test(fid)) return "each file names its id";
  const b = r.base;
  let base: RowChange["base"];
  if (b === null) base = null;
  else if (b && typeof b === "object" && Number.isSafeInteger((b as Record<string, unknown>).rev) && typeof (b as Record<string, unknown>).gone === "boolean") {
    base = { rev: Number((b as Record<string, unknown>).rev), gone: Boolean((b as Record<string, unknown>).gone) };
  } else return `${fid}: base is the row it was made over — {rev, gone} — or null for a file never seen`;
  const tells: Pick<RowChange, "tells"> = r.hand === true ? { tells: "person" } : {};
  if (r.gone !== undefined) {
    const gone: Tombstone = { path: r.path as string, rev: r.rev as number, ts: r.gone as number, by: r.by as string };
    if (r.to !== undefined) gone.to = r.to as string;
    return { fid, base, ...tells, now: { gone } };
  }
  const file = { path: r.path, rev: r.rev, hash: r.hash, size: r.size, by: r.by, ...(r.mtime === undefined ? {} : { mtime: r.mtime }) };
  return { fid, base, ...tells, now: { file: file as ManifestFile } };
}

/** Store a device's change, or answer why not. `calls` takes the agents
 *  there is something to call about at once. */
export async function postFiles(request: Request, env: Env, calls: (agents: readonly string[]) => void): Promise<Response> {
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_CHANGE_BYTES) return json({ error: "a change is at most 4 MB — send it in parts" }, 413);
  const body = jsonObjectOf(bytes);
  if (!body || !Array.isArray(body.files) || !Number.isSafeInteger(body.seen)) {
    return json({ error: "a change is {seen, files, pages?, mounts?, tags?}" }, 400);
  }
  const rows: RowChange[] = [];
  const ids = new Set<string>();
  for (const raw of body.files) {
    const row = rowChangeOf(raw);
    if (typeof row === "string") return json({ error: row }, 400);
    if (ids.has(row.fid)) return json({ error: `${row.fid} is named twice` }, 400);
    ids.add(row.fid);
    const problem = rowProblem(row.fid, row.now);
    if (problem) return json({ error: problem }, 400);
    rows.push(row);
  }
  const isMap = (v: unknown): boolean => v !== null && typeof v === "object" && !Array.isArray(v);
  if (body.pages !== undefined && !isMap(body.pages)) return json({ error: "public must be an object" }, 400);
  if (body.mounts !== undefined && !isMap(body.mounts)) return json({ error: "mounts must be an object" }, 400);
  if (body.tags !== undefined && body.tags !== null && !Array.isArray(body.tags)) return json({ error: "tags must be a list" }, 400);
  if (body.folders !== undefined && !(Array.isArray(body.folders) && body.folders.every((f) => typeof f === "string" && f !== ""))) {
    return json({ error: "folders is a list of the folders that were moved, by where each was" }, 400);
  }
  const set: { -readonly [K in keyof ChangeSet]: ChangeSet[K] } = { rows, seen: Number(body.seen) };
  if (body.pages !== undefined) set.pages = body.pages as ChangeSet["pages"];
  if (body.mounts !== undefined) set.mounts = body.mounts as ChangeSet["mounts"];
  if (body.tags !== undefined) set.tags = body.tags as ChangeSet["tags"];
  if (body.folders !== undefined) set.folders = body.folders as string[];

  const db = await dbOf(env);
  const head = await readHead(db, spaceOf(env));
  if (!head) return notBound();
  // The tags are Library's: a space's change that names none says nothing.
  if (head.space !== "" && (set.tags === null || set.tags?.length === 0)) delete set.tags;
  // A change of nothing is stored as nothing: no number is spent on it.
  if (rows.length === 0 && set.pages === undefined && set.mounts === undefined && set.tags === undefined) return json({ seq: head.seq });
  const section = new FileList(db, head);
  const stale = json({ error: "the list changed since it was read — read it again", code: "stale" }, 409);
  // Made over what is there now, or it is another device's race to lose. A
  // file the device never had, or holds gone, is one with no live row here:
  // each side lets gone rows go by its own clock, so either may still hold
  // one the other has let go of.
  const before = await section.rows(rows.map((r) => r.fid));
  for (const r of rows) {
    const row = before.get(r.fid);
    if (r.base === null || r.base.gone ? row !== undefined && !row.gone : !row || row.gone || row.rev !== r.base.rev) return stale;
  }
  // Each row made over the row as it is, which the batch holds it to — and
  // counts by.
  set.rows = rows.map((r) => {
    const row = before.get(r.fid);
    return { ...r, base: row ? { rev: row.rev, gone: row.gone } : null, ...wasOf(row) };
  });
  if (
    ((set.pages !== undefined || overPages(set.rows)) && head.pagesSeq > set.seen) ||
    (set.mounts !== undefined && head.mountsSeq > set.seen) ||
    (set.tags !== undefined && head.tagsSeq > set.seen)
  ) {
    return stale;
  }

  // The list as the change leaves it, for what it adds up to.
  const after = new ChangedIndex(new StoredIndex(section));
  for (const r of set.rows) await after.set(r.fid, "file" in r.now ? r.now.file : null);
  const of = kindOf(env);
  const now = Date.now();
  const problem = await checkSet(after, section, set, of, now);
  if (problem) return json({ error: problem }, 400);
  if (takesShared(env, after)) return json({ error: NOT_YOURS_TO_TAKE }, 409);
  if (set.pages !== undefined) {
    const taken = await takenSlugs(db, head.space, await section.pages(), set.pages);
    if (taken.length > 0) return json({ ...takenError(taken), code: "taken" }, 409);
  }
  if (of === "document") {
    const name = documentNameOf((await after.all()).map((e) => e.file.path));
    if (name !== null) set.documentName = name;
  }
  try {
    const { seq, making, calls: at } = storedAnswer(await db.batch(changeStatements(db, head, set, now)), set);
    calls(at);
    const answer: FilesStored = { seq, making: Object.fromEntries(making) };
    return json(answer);
  } catch (e) {
    switch (failedOn(e)) {
      case "stale":
        return stale;
      case "taken":
        return json({ error: "a path or an address it names was taken meanwhile — read the list again", code: "stale" }, 409);
      case "clash":
        return json({ error: "a file would be where a folder is, or inside another file" }, 409);
      case "full":
        return json({ error: TOO_MANY_FILES }, 409);
      default:
        throw e;
    }
  }
}
