// A person's changes to documents, from a browser, their search and who
// links to a document (web.ts lists the routes).
//
// A save is the note and its comments together: the text is one file and
// the comment threads another (src/metaFile.ts), and a browser that saved
// them in two requests could leave a marker in the text with no thread
// behind it. So both go in one write of the file list, each over the revision the
// browser read, and when either has moved on neither is written — the
// browser is told which, reads it again and merges.
//
// What is written is what the person's editor made of the document, markers
// and sidecar included: nothing here second-guesses it, as nothing
// second-guesses the files a Mac syncs. Whom the save newly mentions, or
// puts in a person tag, the browser says too (`mentions`, `tagged`): it
// holds the version it saved over, as a Mac's engine does, and they are
// told once the save has landed (notifications.ts). It says too whether the
// save changes what the note says (`hand`), which the marker of a comment
// does not: only then are agents called about it (webhookFiles.ts).
//
// Every change answers `seq`, the number the section's list has once it was
// made. A browser that held the number before it holds the list still, with
// this one change in it, and asks for nothing.

import {
  acrossCalls,
  copyTo,
  moveAcross,
  moveWithin,
  removeDocument,
  removeVersion,
  removeView,
  removedAgain,
  repointPages,
  sentAgain,
  unpublishedBy,
  versionPath,
  type MoveAsk,
} from "./changes";
import { Refusal, commit, contentHash, newFileId, storedAs, type Committed, type Tx } from "./commit";
import { docExists, locate, nameOf, pathProblem, primaryOf, versionFlag, type Entry } from "./documents";
import { historyFor } from "./history";
import { json, readJsonObject } from "./http";
import { MAX_FILE_BYTES, SHARE_ID_RE, contentTypeOf, validPath } from "./layout";
import { indexBeforeMove, linksAfterMove, movedAgain, rewriteLinks, type Moved, type Relinker } from "./linkRewrite";
import { moveNotes } from "./moves";
import { NO_VERSION, putBack, readVersion, versionAt } from "./noteVersions";
import { setMount } from "./mounts";
import { isTagged, tellAfter } from "./notifications";
import { askOf, limitOf, linkersOf, mirrorAfter, searchIn } from "./search";
import { asksSomething, driveAskOf, foundOf, searchDrive } from "./driveTags";
import { callAfter } from "./webhooks";
import { listOpenSpaces, openSpace, sharedEnv, spaceEnv, type Where } from "./spaces";
import { filtersOf, readTagList, readyFilters } from "./tagList";
import { refuse, sectionOf, trimSlashes, type WebCall } from "./webCall";
import type { DriveFound, LinkersAnswer, SearchAnswer, SearchIndexing } from "./wire";
import { dbOf, openWorkspace } from "./workspace";
import { META_SUFFIX } from "../../src/metaFile";

/** `commit` in a section, signed with the person at the browser, and the
 *  agents called that hear of it at once. `before` is the change's last step
 *  before it is stored, and `quiet` a change they are not called about
 *  (commit.ts). `busy`: the request has the rest of its queries to spend, so
 *  whoever is to hear of it is called by the timer (`callDue`, webhooks.ts). */
async function change<T>(
  c: WebCall,
  where: Where,
  fn: (tx: Tx) => Promise<T | Refusal>,
  { busy, ...opts }: { before?: (value: T) => Promise<void>; quiet?: boolean; busy?: boolean } = {},
): Promise<Committed<T> | Refusal> {
  const made = await commit(where.env, c.auth.memberId, fn, { at: where, ...opts });
  if (!busy && !(made instanceof Refusal)) callAfter(c, made.calls);
  return made;
}

/** What a change is answered with: what it did, and the section's number
 *  after it — a browser that held the list at the one before holds it now
 *  with what the change says it wrote (src/web/workspace.ts, `keep`). */
const answered = (made: Committed<Record<string, unknown>>): Response => json({ ...made.value, seq: made.seq });

/* ---------- Saving ---------- */

type Part = "md" | "meta";

/** One file of a save: its new text, over the revision that was read — null
 *  when there must be no such file yet. */
type Save = { bytes: Uint8Array; ifRev: number | null };

function saveOf(raw: unknown, part: Part): Save | null | Refusal {
  if (raw === undefined) return null;
  const given = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const { text, ifRev } = given;
  if (typeof text !== "string" || !(ifRev === null || (typeof ifRev === "number" && Number.isInteger(ifRev) && ifRev > 0))) {
    return new Refusal(400, `${part} is {text, ifRev}: the new text, and the revision that was read — null for a file that must not exist yet`);
  }
  const bytes = new TextEncoder().encode(text);
  return bytes.byteLength > MAX_FILE_BYTES ? new Refusal(413, "that is too large — a file may be 25 MB") : { bytes, ifRev };
}

/** Why a file is not written over what is there now, or null. A save of
 *  what is stored already writes over nothing: it is the same save sent
 *  again, once Cloudflare stopped it after it had landed, and it is saved. */
async function movedOn(part: Part, save: Save, current: Entry | null): Promise<Refusal | null> {
  const { ifRev } = save;
  const rev = current?.file.rev ?? null;
  if (rev === ifRev || (current && current.file.hash === (await contentHash(save.bytes)))) return null;
  const it = part === "md" ? "this note" : "this document's comments";
  const how =
    rev === null
      ? "deleted somewhere else after it was opened here"
      : ifRev === null
        ? "made somewhere else before it was saved here"
        : "changed somewhere else after it was opened here";
  return new Refusal(409, `${it} ${part === "md" ? "was" : "were"} ${how}`, { part, rev });
}

export async function putDoc(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const where = await sectionOf(c, q.get("space"));
  if (where instanceof Refusal) return refuse(where);
  const path = q.get("path") ?? "";
  const body = await readJsonObject(c.request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const md = saveOf(body.md, "md");
  if (md instanceof Refusal) return refuse(md);
  const meta = saveOf(body.meta, "meta");
  if (meta instanceof Refusal) return refuse(meta);
  if (!md && !meta) return json({ error: "say what to save: md, meta or both" }, 400);
  const mentions: unknown = body.mentions ?? [];
  if (!Array.isArray(mentions) || !mentions.every((m): m is string => typeof m === "string")) {
    return json({ error: "mentions is the member ids of the people this save newly mentions" }, 400);
  }
  const tagged: unknown = body.tagged ?? [];
  if (!Array.isArray(tagged) || !tagged.every(isTagged)) {
    return json({ error: "tagged is [{tag, person}]: each person tag this save newly puts somebody in, and their member id" }, 400);
  }
  // The file people open, which a mention is told of.
  const opened: { fid?: string } = {};

  const made = await change(c, where, async (tx) => {
    const index = tx.index;
    const at = await locate(index, path, null);
    if (at instanceof Refusal) return at;
    const { doc } = at;

    let text: Entry | null = null;
    if (md) {
      // The text of a document is its markdown. An html page is made
      // elsewhere and shown here.
      if (at.asked === "html") return new Refusal(400, "an html page is not edited in a browser — name the note");
      const moved = await movedOn("md", md, doc.md);
      if (moved) return moved;
      const target = await versionPath(index, at, "md");
      if (target instanceof Refusal) return target;
      const fid = doc.md?.fid ?? newFileId();
      text = { fid, file: await tx.write(fid, target, md.bytes, contentTypeOf(target)) };
      // An html-only document that gains its markdown: its page becomes the
      // markdown's, which is what gives it the MD/HTML switch.
      if (!doc.md && doc.html) await repointPages(tx, doc.html.fid, text);
    }

    let comments: Entry | null = null;
    if (meta) {
      const whose = text ?? primaryOf(doc);
      if (!whose) return new Refusal(404, `there is no document at "${path}"`);
      const moved = await movedOn("meta", meta, doc.meta);
      if (moved) return moved;
      const target = doc.meta?.file.path ?? `${nameOf(whose.file.path).stem}${META_SUFFIX}`;
      const fid = doc.meta?.fid ?? newFileId();
      comments = { fid, file: await tx.write(fid, target, meta.bytes, contentTypeOf(target)) };
    }
    opened.fid = (text ?? primaryOf(doc))?.fid;
    return { text, comments };
  }, { quiet: body.hand !== true });
  if (made instanceof Refusal) return refuse(made);
  await mirrorAfter({ env: where.env, ctx: c.ctx }, made);
  if (opened.fid !== undefined) await tellAfter(c, c.auth, [{ space: where.space, file: opened.fid, people: mentions, tagged }]);
  // Each file saved as the list now holds it.
  const { text, comments } = made.value;
  return json({
    ...(text ? { md: storedAs(made, text.fid, text.file) } : {}),
    ...(comments ? { meta: storedAs(made, comments.fid, comments.file) } : {}),
    seq: made.seq,
  });
}

/* ---------- Putting a version back ---------- */

export async function postRestore(c: WebCall): Promise<Response> {
  const body = await readJsonObject(c.request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const version = (body.version ?? {}) as { space?: unknown; rev?: unknown };
  const { ifRev } = body;
  if (typeof body.path !== "string" || typeof version.rev !== "number" || typeof ifRev !== "number") {
    return json({ error: "a restore is {space, path, version: {space, rev}, ifRev}: which version, and the revision that was read" }, 400);
  }
  const path = body.path;
  const where = await sectionOf(c, body.space);
  if (where instanceof Refusal) return refuse(where);
  const kept = await sectionOf(c, version.space);
  if (kept instanceof Refusal) return refuse(kept);
  const note = (await (await openWorkspace(where.env))?.index.at(path)) ?? null;
  const history = note ? await historyFor(c.env, c.auth, where.space, note.fid) : new Refusal(404, `there is no document at "${path}"`);
  if (history instanceof Refusal) return refuse(history);
  const found = versionAt(history, version.rev, kept.space);
  const then = found ? await readVersion(kept, history.file, found) : NO_VERSION;
  if (then instanceof Refusal) return refuse(then);

  const made = await change(c, where, async (tx) => {
    const at = await locate(tx.index, path, "md");
    if (at instanceof Refusal) return at;
    const { doc } = at;
    const { md } = doc;
    if (!md) return new Refusal(404, `there is no document at "${path}"`);
    const moved = await movedOn("md", { bytes: then.bytes, ifRev }, md);
    if (moved) return moved;
    return putBack(tx, { ...doc, md }, then);
  });
  if (made instanceof Refusal) return refuse(made);
  await mirrorAfter({ env: where.env, ctx: c.ctx }, made);
  const { md, meta, view } = made.value;
  const stored = (e: Entry) => storedAs(made, e.fid, e.file);
  return json({ md: stored(md), ...(meta ? { meta: stored(meta) } : {}), ...(view ? { view: stored(view) } : {}), seq: made.seq });
}

/* ---------- Removing ---------- */

export async function deleteDoc(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const where = await sectionOf(c, q.get("space"));
  if (where instanceof Refusal) return refuse(where);
  const path = q.get("path") ?? "";
  const version = versionFlag(q.get("v"));
  if (version instanceof Refusal) return refuse(version);

  const made = await change(c, where, async (tx) => {
    const at = await locate(tx.index, path, version);
    if (at instanceof Refusal) return at;
    const { doc } = at;
    // Sent again by whoever removed it a moment ago: answered as it was.
    const again = async () => (sentAgain(c.request) ? await removedAgain(tx, { stem: doc.stem, version }) : null);
    if (!docExists(doc)) return (await again()) ?? new Refusal(404, `there is no document at "${path}"`);
    const gone = version && !(version === "md" ? doc.md : doc.html) ? await again() : null;
    if (gone) return gone;
    return version ? removeVersion(tx, doc, version) : removeDocument(tx, doc, c.url.origin);
  });
  if (made instanceof Refusal) return refuse(made);
  await mirrorAfter({ env: where.env, ctx: c.ctx }, made);
  return answered(made);
}

/** A note's view: the note is shown plain from then on. */
export async function deleteView(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const where = await sectionOf(c, q.get("space"));
  if (where instanceof Refusal) return refuse(where);
  const path = q.get("path") ?? "";
  const made = await change(c, where, async (tx) => {
    const at = await locate(tx.index, path, null);
    if (at instanceof Refusal) return at;
    if (!docExists(at.doc)) return new Refusal(404, `there is no document at "${path}"`);
    return removeView(tx, at.doc, sentAgain(c.request));
  });
  if (made instanceof Refusal) return refuse(made);
  return answered(made);
}

/** Everything under a folder. A folder is its files: once they are gone, so is it. */
export async function deleteFolder(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const where = await sectionOf(c, q.get("space"));
  if (where instanceof Refusal) return refuse(where);
  const path = trimSlashes(q.get("path"));
  const problem = path === "" ? "say which folder" : pathProblem(path);
  if (problem) return json({ error: problem }, 400);

  const made = await change(c, where, async (tx) => {
    const inside = await tx.index.under(path);
    if (inside.length === 0) {
      return (sentAgain(c.request) ? await removedAgain(tx, { folder: path }) : null) ?? new Refusal(404, `there is no folder "${path}"`);
    }
    for (const e of inside) await tx.remove(e.fid);
    // The folder as it is spelled, which is not always how it was named;
    // and the pages of what was in it, which went with it.
    return { kind: "folder", path: inside[0].file.path.slice(0, path.length), files: inside.length, ...unpublishedBy(tx, c.url.origin) };
  });
  if (made instanceof Refusal) return refuse(made);
  await mirrorAfter({ env: where.env, ctx: c.ctx }, made);
  return answered(made);
}

/* ---------- Moving ---------- */

/** One end of a move: a section, and a path in it — "" the section's top. */
function endOf(raw: unknown): { space: unknown; path: string } | null {
  if (raw === null || typeof raw !== "object") return null;
  const given = raw as Record<string, unknown>;
  return typeof given.path === "string" ? { space: given.space, path: trimSlashes(given.path) } : null;
}

/** What a move or a copy names: what it is, the section it is in and the
 *  one it goes to. `wait`: a move that waits for the index of links
 *  (`postMove`). */
type Placed = { ask: MoveAsk; source: Where; dest: Where; wait: boolean };

async function placedOf(c: WebCall, verb: "move" | "copy"): Promise<Placed | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return new Refusal(400, "invalid json body");
  const from = endOf(body.from);
  const to = endOf(body.to);
  const { kind } = body;
  if (!from || !to || from.path === "" || (kind !== "document" && kind !== "folder")) {
    return new Refusal(400, `a ${verb} is {from: {space, path}, to: {space, path}, kind: "document" | "folder"}`);
  }
  const source = await sectionOf(c, from.space);
  if (source instanceof Refusal) return source;
  const dest = await sectionOf(c, to.space);
  if (dest instanceof Refusal) return dest;
  // The top of a section is where a folder moved from another one goes when
  // it is to be that section: a folder that is being shared.
  const top = to.path === "";
  if (top && !(verb === "move" && kind === "folder" && source.space !== dest.space)) {
    return new Refusal(400, "only a folder moved from another section goes to the top of one — say where this goes");
  }
  const problem = pathProblem(from.path) ?? (top ? null : pathProblem(to.path));
  if (problem) return new Refusal(400, problem);
  // The browser shows the tree and names the place: never "into this folder".
  // And it asks again for a folder that is more than one request carries.
  return { ask: { from: from.path, to: to.path, what: kind, into: () => false, parts: verb === "move" }, source, dest, wait: body.wait === true };
}

/** A person at a browser, as who has links written: their own My files is
 *  the one written in beside Library, and the note this browser has open
 *  is theirs to have written. */
const relinker = (c: WebCall): Relinker => ({ by: c.auth.memberId, member: c.auth.memberId, device: c.auth.deviceId });

/** A move as it was made (`kind`, `from`, `to` as `move` answers them: a
 *  document's path without its extension), in the sections it was made in. */
function movedOf(kind: unknown, from: unknown, to: unknown, source: Where, dest: Where): Moved {
  const end = (section: Where, path: unknown) => ({ space: section.space, env: section.env, path: typeof path === "string" ? path : "" });
  return { kind: kind === "folder" ? "folder" : "document", from: end(source, from), to: end(dest, to) };
}

/** A document or a folder, to exactly where the browser said: a rename, a
 *  move to another folder, or a move to another section — where a folder of
 *  more files than a request carries goes in parts (`remaining`, changes.ts).
 *  Then the links around it are written, as many as the request has calls
 *  for (`links`, linkRewrite.ts): the browser asks `POST links` for the rest. */
export async function postMove(c: WebCall): Promise<Response> {
  const placed = await placedOf(c, "move");
  if (placed instanceof Refusal) return refuse(placed);
  const { ask, source, dest, wait } = placed;
  // The index of links is read up before the move, and a move asked for
  // with `wait` waits for it (`indexBeforeMove`, linkRewrite.ts): `202`, as
  // a search's, and the browser asks again — without `wait` once the index
  // is getting nowhere, which moves at once (as the agents' route, agentDocs.ts).
  const who = relinker(c);
  // Each move is noted before it is stored, and one whose answer never
  // reached the browser — Cloudflare stopped the request — is answered when
  // it is asked again, though nothing is at `from` by then (moves.ts).
  const notes = moveNotes(c.env, c.auth.memberId, (answer) => {
    const m = movedOf(answer.kind, answer.from, answer.to, source, dest);
    return { kind: m.kind, from: { space: m.from.space, path: m.from.path }, to: { space: m.to.space, path: m.to.path } };
  });
  const again = async (refused: Refusal): Promise<Response> => {
    const answer =
      refused.status === 404 && sentAgain(c.request)
        ? await movedAgain(
            { ...who, origin: c.url.origin },
            { space: source.space, env: source.env, paths: [ask.from, nameOf(ask.from).stem] },
            { space: dest.space, env: dest.env, paths: [ask.to, nameOf(ask.to).stem] },
            ask.what === "folder" ? "folder" : "document",
          )
        : null;
    return answer ? json(answer) : refuse(refused);
  };
  const ready = wait ? await indexBeforeMove(who, source, dest) : { spent: 0 };
  if (source.space !== dest.space) {
    if ("indexing" in ready) return json({ indexing: true, pending: ready.indexing } satisfies SearchIndexing, 202);
    // The mirrors are caught up before the answer, not after it: the links are read from them.
    const moved = await moveAcross({ by: c.auth.memberId, ctx: undefined, origin: c.url.origin }, source, dest, ask, false, notes);
    if (moved instanceof Refusal) return again(moved);
    // A folder still on its way has its links written once all of it is there.
    if (moved.remaining !== undefined) return json(moved);
    const links = await linksAfterMove(who, movedOf(moved.kind, moved.from, moved.to, source, dest), { spent: acrossCalls(moved.files) + ready.spent });
    return json({ ...moved, links });
  }
  if ("indexing" in ready) {
    // Not made yet — and one that would be refused is refused now, not after the wait.
    const would = await commit(source.env, c.auth.memberId, async (tx) => moveWithin(tx, ask), { dryRun: true, at: source });
    return would instanceof Refusal ? again(would) : json({ indexing: true, pending: ready.indexing } satisfies SearchIndexing, 202);
  }
  const made = await change(c, source, async (tx) => moveWithin(tx, ask), { before: notes.landing, busy: true });
  if (made instanceof Refusal) return again(made);
  // A move changes no text, but it moves the number the mirror is whole at:
  // before the answer, because the links around the move are read from it.
  await mirrorAfter({ env: source.env, ctx: undefined }, made);
  if (!made.wrote) return answered(made);
  const links = await linksAfterMove(who, movedOf(made.value.kind, made.value.from, made.value.to, source, source), { spent: ready.spent });
  return answered({ ...made, value: { ...made.value, links } });
}

/**
 * Go on writing the links around a move that was made: the body is the
 * move's own, and `after` the last answer's `links.next`. Answers what
 * `move` answers under `links`, to be asked again while `left` is not 0; a
 * `202` while the index of links catches up, as a search's.
 */
export async function postLinks(c: WebCall): Promise<Response> {
  const body = await readJsonObject(c.request);
  const from = endOf(body?.from);
  const to = endOf(body?.to);
  const kind = body?.kind;
  const after = body?.after;
  if (!body || !from || !to || (kind !== "document" && kind !== "folder") || (after !== undefined && typeof after !== "string")) {
    return json({ error: 'say what moved: {from: {space, path}, to: {space, path}, kind: "document" | "folder", after?}' }, 400);
  }
  const source = await sectionOf(c, from.space);
  if (source instanceof Refusal) return refuse(source);
  const dest = await sectionOf(c, to.space);
  if (dest instanceof Refusal) return refuse(dest);
  const problem = (from.path === "" ? null : pathProblem(from.path)) ?? (to.path === "" ? null : pathProblem(to.path));
  if (problem) return json({ error: problem }, 400);
  const stem = (path: string): string => (kind === "document" ? nameOf(path).stem : path);
  const round = await rewriteLinks(relinker(c), movedOf(kind, stem(from.path), stem(to.path), source, dest), { after });
  if (round === "nothing") return json({ error: `there is nothing at "${to.path}"` }, 404);
  if (round instanceof Refusal) return refuse(round);
  if ("indexing" in round) return json({ indexing: true, pending: round.indexing } satisfies SearchIndexing, 202);
  return json(round);
}

/** A document or a folder again, at exactly where the browser said: beside
 *  what it was copied from, in another folder, or in another section. */
export async function postCopy(c: WebCall): Promise<Response> {
  const placed = await placedOf(c, "copy");
  if (placed instanceof Refusal) return refuse(placed);
  const made = await copyTo({ by: c.auth.memberId, ctx: c.ctx, origin: c.url.origin }, placed.source, placed.dest, placed.ask);
  return made instanceof Refusal ? refuse(made) : answered(made);
}

/* ---------- Where a share sits ---------- */

/**
 * Say where a share sits in the section it is in: the folder of that section
 * its item is in. The entry is the section's file list's (`mounts`), so it
 * lands with a compare-and-swap like any change to the tree; who can open
 * the share is never read from it (spaces.ts).
 */
export async function putMount(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const where = await sectionOf(c, q.get("space"));
  if (where instanceof Refusal) return refuse(where);
  const id = q.get("id") ?? "";
  const body = await readJsonObject(c.request);
  const dir = trimSlashes(body?.dir);
  const was = body?.was === undefined ? undefined : trimSlashes(body.was);
  if (!body || !SHARE_ID_RE.test(id) || typeof body.dir !== "string" || (dir !== "" && !validPath(dir)) || (was !== undefined && !validPath(was))) {
    return json({ error: "a mount is {dir, was?}, for the share ?id= in the section ?space=" }, 400);
  }
  const share = await openSpace(c.env, c.auth, id);
  if (share === null) return json({ error: "the domain's database isn't answering — try again in a moment" }, 503);
  if (share === "none" || share.parent !== where.space) return json({ error: "that is not something shared from here" }, 404);

  const made = await setMount(where.env, c.auth.memberId, id, { dir, ...(was === undefined ? {} : { was }) });
  return made instanceof Refusal ? refuse(made) : json({ seq: made.seq });
}

/* ---------- Searching ---------- */

/** Every section the person can open, the shared workspace first, from the
 *  one a request's `after` names on: as many as a request opens are read,
 *  and its answer's `next` says where the next request starts. Null when the
 *  domain's database isn't answering. */
async function sectionsFrom(c: WebCall): Promise<{ after: number; sections: Where[] } | null> {
  const spaces = await listOpenSpaces(c.env, c.auth);
  if (spaces === null) return null;
  const raw = Number(c.url.searchParams.get("after") ?? "0");
  const after = Number.isInteger(raw) && raw > 0 ? raw : 0;
  const sections: Where[] = [
    { space: "", mount: "", env: sharedEnv(c.env) },
    ...spaces.map((s) => ({ space: s.id, mount: "", env: spaceEnv(c.env, s) })),
  ].slice(after);
  return { after, sections };
}

/** Every section the person can open (`sectionsFrom`). A hit names its
 *  section and its file by their ids, with its facts: the browser holds the
 *  file lists. `tag=name:value` (repeatable) narrows it to notes with that
 *  tag, and `tag=name` to notes with the tag at all; the browser sends only
 *  listed names, spelled as the list spells them, and the four automatic
 *  tags'. A person tag's value, or Created by's or Edited by's, is a name,
 *  or `me`: whom it names is found here (`withPersons`); a day of Created
 *  or Edited is the whole day where the browser is (`zone=`). */
export async function getSearch(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const asked = filtersOf(q, "tag");
  if (asked instanceof Refusal) return refuse(asked);
  const list = await readTagList(c.env);
  const tags = asked.length > 0 ? await readyFilters(c.env, c.auth, q, asked, list) : asked;
  // Documents, Drive files or both (driveTags.ts): a kind or a type is the Drive's alone.
  const only = q.get("kind") || q.get("type") ? "drive" : q.get("only") === "docs" || q.get("only") === "drive" ? q.get("only") : null;
  let drive: { drive: DriveFound[]; driveMore: number } | null = null;
  if (only !== "docs" && !q.has("after")) {
    const driveAsk = driveAskOf(q, tags, list);
    if (driveAsk instanceof Refusal) return refuse(driveAsk);
    if (only === "drive" && !asksSomething(driveAsk)) return refuse(new Refusal(400, "say what to search for"));
    const page = await searchDrive(await dbOf(c.env), { roots: [""], member: c.auth.memberId }, { ...driveAsk, limit: limitOf(q), after: 0 }, c.auth.memberId);
    const caller = { id: c.auth.memberId, person: c.auth.memberId, tags: list };
    drive = { drive: page.found.map((f) => foundOf(f, caller)), driveMore: page.more };
  }
  // The Drive alone: no document index is caught up, and nothing waits.
  if (only === "drive") return json({ query: (q.get("q") ?? "").trim(), results: [], total: 0, ...drive! } satisfies SearchAnswer);
  const ask = askOf(q, "", tags);
  if (ask instanceof Refusal) return refuse(ask);
  const from = await sectionsFrom(c);
  if (from === null) return json({ error: "search needs this domain's database, which isn't answering — try again in a moment" }, 503);
  const { after, sections } = from;

  const found = await searchIn(c.env, sections, ask);
  if (found instanceof Refusal) return refuse(found);
  if ("indexing" in found) return json({ indexing: true, pending: found.indexing } satisfies SearchIndexing, 202);
  return json({
    query: ask.query,
    results: found.hits.map((hit) => ({
      space: hit.space,
      fid: hit.fid,
      path: hit.path,
      matches: hit.matches,
      ...(hit.moreLines > 0 ? { moreLines: hit.moreLines } : {}),
      ...(hit.inName ? { inName: true } : {}),
      ...(hit.inComments ? { inComments: true } : {}),
      facts: hit.facts,
    })),
    total: found.total,
    ...(found.total > found.hits.length ? { truncated: true } : {}),
    // Too large to mirror — said, rather than silently never found.
    ...(found.notSearched.length > 0 ? { notSearched: found.notSearched } : {}),
    // More sections than one request opens: the rest are the next request's.
    ...(found.left.length > 0 ? { next: after + sections.length - found.left.length } : {}),
    // The Drive's files, on the first page.
    ...(drive ?? {}),
  } satisfies SearchAnswer);
}

/* ---------- Who links to a document ---------- */

/**
 * The notes that link to the document at `path` of `space`, in every section
 * the person can open (`sectionsFrom`), each by its section and its file
 * there: what the document's *Linked from* lists. From the `links` index
 * (search.ts), caught up first as a search is: a `202` while it reads, and
 * the browser asks again. A document the browser has yet to send is none
 * here, and nothing links to it.
 */
export async function getLinks(c: WebCall): Promise<Response> {
  const q = c.url.searchParams;
  const where = await sectionOf(c, q.get("space"));
  if (where instanceof Refusal) return refuse(where);
  const path = q.get("path") ?? "";
  const ws = await openWorkspace(where.env);
  if (!ws) return json({ error: where.space === "" ? "this domain holds no workspace yet" : `there is no document at "${path}"` }, 404);
  const at = await locate(ws.index, path, null);
  if (at instanceof Refusal) return refuse(at);
  if (!docExists(at.doc)) return json({ error: `there is no document at "${path}"` }, 404);
  const targets = [at.doc.md?.fid, at.doc.html?.fid].filter((fid): fid is string => fid !== undefined);

  const from = await sectionsFrom(c);
  if (from === null) return json({ error: "this needs the domain's database, which isn't answering — try again in a moment" }, 503);
  const { after, sections } = from;
  const found = await linkersOf(c.env, sections, targets);
  if (found instanceof Refusal) return refuse(found);
  if ("indexing" in found) return json({ indexing: true, pending: found.indexing } satisfies SearchIndexing, 202);
  return json({
    to: found.linkers.map(({ space, fid }) => ({ space, fid })),
    // More sections than one request opens: the rest are the next request's.
    ...(found.left.length > 0 ? { next: after + sections.length - found.left.length } : {}),
  } satisfies LinkersAnswer);
}
