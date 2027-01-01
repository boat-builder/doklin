// What a change to the tree does to a section's file list, whoever makes it.
//
// An agent's routes (agentDocs.ts) and a person's in a browser (webDocs.ts)
// take different requests, allow different things and word their answers for
// different readers. What then happens to the list is one thing, and it
// is here, once: removing a document or one of its versions, moving a
// document or a folder — inside a section, or from one to another — and
// what each does to the pages of what it touches.
//
// Everything here goes through `commit` (commit.ts), so a document's files
// land in one write of the list or not at all. A move from one section to
// another is the one change that is more than one write: the place it goes to
// first. A copy is that first write and nothing after it.
//
// And a folder too large for one request to carry between sections is the
// one change that is more than one request, for an asker who said it will
// ask again (`MoveAsk.parts`): each request moves whole documents, the answer
// says how many files are still where they were, and until it says none the
// folder is in both places.

import { Refusal, commit, newFileId, type Committed, type Tx } from "./commit";
import { VERSION_WORD, basename, docExists, filesOf, locate, nameOf, pathProblem, without, type Doc, type Entry, type Index, type Named, type Version } from "./documents";
import { blobKey, contentTypeOf } from "./layout";
import type { PublicEntry } from "./manifest";
import { mirrorAfter, type Known } from "./search";
import type { Where } from "./spaces";
import { openWorkspace } from "./workspace";
import { META_SUFFIX, VIEW_SUFFIX, metaIsEmpty, parseEntityMeta, partSuffixOf, serializeEntityMeta } from "../../src/metaFile";

/** Who is making a change that is more than one write. */
export type Mover = {
  /** What `by` is signed with. */
  by: string;
  /** Absent under test, where work that would run after the response is awaited instead. */
  ctx: ExecutionContext | undefined;
  /** The domain, for the addresses an answer names. */
  origin: string;
};

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/* ---------- The pages of what changes ---------- */

/** Point every page that shows `from` at `to` instead — a document's page
 *  belongs to its markdown when it has one, and to its html when it has not. */
export async function repointPages(tx: Tx, from: string, to: Entry): Promise<void> {
  const pages = await tx.pages();
  for (const [slug, entry] of Object.entries(pages)) {
    if (entry.file !== from) continue;
    pages[slug] = { ...entry, file: to.fid };
    tx.touch();
  }
}

/** The addresses a change stopped by removing what they showed, said in an
 *  answer only when there are some (`Tx.unpublished`, commit.ts). */
export const unpublishedBy = (tx: Tx, origin: string): { unpublished?: string[] } =>
  tx.unpublished.length > 0 ? { unpublished: tx.unpublished.map((slug) => `${origin}/${slug}`).sort() } : {};

/* ---------- Writing ---------- */

/** The path a version of a document is at, or would be created at — or why
 *  nothing can be created there. */
export async function versionPath(index: Index, at: Named, version: Version): Promise<string | Refusal> {
  const current = version === "md" ? at.doc.md : at.doc.html;
  if (current) return current.file.path;
  const target = await index.spelled(version === "md" ? at.mdPath : at.htmlPath);
  const place = await index.placeProblem(target);
  if (place) return new Refusal(409, place);
  const inTheWay = await index.at(target);
  return inTheWay ? new Refusal(409, `"${inTheWay.file.path}" is already there`) : target;
}

/* ---------- Removing ---------- */

/** How long after a change the same change from the same person, sent
 *  again, is taken for it: its asker was never answered — Cloudflare stopped
 *  the request, past its CPU limit, after it had landed — and asks again. */
export const AGAIN_MS = 10 * 60 * 1000;

/** A request its client sends again because Cloudflare cut the one before it
 *  off (`x-doklin-again: 1`, cli/src/http.rs ⇄ src/web/http.ts): only such a
 *  request is answered by what the one before may have done. The same thing
 *  asked anew is answered as things stand: a version removed a minute ago is
 *  not there. */
export const sentAgain = (request: Request): boolean => request.headers.get("x-doklin-again") === "1";

/**
 * A removal asked again, when it finds nothing to remove: what the asker
 * removed there a moment ago — the versions of the document at `stem` whose
 * files it laid tombstones for (`version` alone, when one was named), or the
 * files under the folder `folder` — answered as the removal was. Null when
 * it removed nothing there.
 */
export async function removedAgain(tx: Tx, at: { stem: string; version: Version | null } | { folder: string }): Promise<Record<string, unknown> | null> {
  const there = (await tx.laidSince(tx.now - AGAIN_MS)).filter((t) =>
      "folder" in at
        ? t.path.toLowerCase().startsWith(`${at.folder.toLowerCase()}/`)
        : sameName(nameOf(t.path).stem, at.stem) && (at.version === null || nameOf(t.path).version === at.version),
    );
  // A removal lays its tombstones at one moment: the latest one there is it.
  const latest = Math.max(...there.map((t) => t.ts ?? 0));
  const removed = there.filter((t) => (t.ts ?? 0) === latest);
  if (removed.length === 0) return null;
  if ("folder" in at) return { kind: "folder", path: at.folder, files: removed.length };
  const versions = new Set(removed.map((t) => nameOf(t.path).version));
  const named = (["md", "html"] as const).filter((v) => versions.has(v));
  return named.length > 0 ? { kind: "document", path: at.stem, versions: named } : null;
}

/** Remove a document whole: both versions, its comments and its view. */
export async function removeDocument(tx: Tx, doc: Doc, origin: string): Promise<Record<string, unknown>> {
  const parts = filesOf(doc);
  for (const part of parts) await tx.remove(part.fid);
  return {
    kind: "document",
    path: doc.stem,
    versions: [...(doc.md ? ["md"] : []), ...(doc.html ? ["html"] : [])],
    // Its pages went with it.
    ...unpublishedBy(tx, origin),
  };
}

/** Take a note's view away: the file goes, the note stays as it is. Asked
 *  again by whoever took it a moment ago, it is answered as it was. */
export async function removeView(tx: Tx, doc: Doc, again: boolean): Promise<Record<string, unknown> | Refusal> {
  const answer = { kind: "view", path: doc.stem };
  if (doc.view) {
    await tx.remove(doc.view.fid);
    return answer;
  }
  if (again && (await tx.laidSince(tx.now - AGAIN_MS)).some((t) => sameName(t.path, `${doc.stem}${VIEW_SUFFIX}`))) return answer;
  return new Refusal(404, `${basename(doc.stem)} has no custom view`);
}

/** Remove one version of a document that has both. */
export async function removeVersion(tx: Tx, doc: Doc, version: Version): Promise<Record<string, unknown> | Refusal> {
  const entry = version === "md" ? doc.md : doc.html;
  const other = version === "md" ? doc.html : doc.md;
  if (!entry) return new Refusal(404, `${doc.stem} has no ${VERSION_WORD[version]} version`);
  if (!other) {
    return new Refusal(409, `that is the only version of ${doc.stem} — remove the document itself`, {
      code: "last_version",
    });
  }
  // The threads anchored in the version go with it: a markdown thread's
  // anchor is a marker in the markdown, an html thread's an element of the page.
  let threads = 0;
  if (doc.meta) {
    const meta = parseEntityMeta((await tx.readText(doc.meta.fid)) ?? "");
    if (version === "md") {
      threads = meta.mthreads.length;
      meta.mthreads = [];
      meta.tcols = [];
    } else {
      threads = meta.hthreads.length;
      meta.hthreads = [];
    }
    if (metaIsEmpty(meta)) await tx.remove(doc.meta.fid);
    else await tx.write(doc.meta.fid, doc.meta.file.path, new TextEncoder().encode(serializeEntityMeta(meta)), contentTypeOf(doc.meta.file.path));
  }
  // A page that showed this file shows the document's other version now —
  // the markdown's page becoming the html's is the usual case, and a page a
  // Mac left on the html while the document had both is the other. Before
  // the file goes, or its page would go with it.
  await repointPages(tx, entry.fid, other);
  await tx.remove(entry.fid);
  return { kind: "document", path: doc.stem, versions: [version], ...(threads > 0 ? { threadsRemoved: threads } : {}) };
}

/* ---------- Moving ---------- */

/** Files a move from one section to another carries, or a copy: each is
 *  read from the bucket and written to it again, and a request has a budget. */
const MAX_FILES_ACROSS = 16;

/** The calls to the bucket a move of `files` files between sections makes
 *  beyond one write's two: each file read and written again, and the writes
 *  that take it out of where it was and carry its pages. What is left of the
 *  request's budget is what the links around it are written with
 *  (linkRewrite.ts). */
export const acrossCalls = (files: unknown): number => 2 * (typeof files === "number" ? files : MAX_FILES_ACROSS) + 6;

/** What a move was asked to do. Both paths are without their slashes. */
export type MoveAsk = {
  from: string;
  /** "" is the top of the section it goes to, for a folder moved from
   *  another: what was in the folder is then what is in the section. */
  to: string;
  /** What `from` is known to be. "either": a document, else a folder. */
  what: "document" | "folder" | "either";
  /** Whether `to` means "into this folder" rather than "as this name" —
   *  asked of what is at the destination. */
  into: (there: Index) => boolean | Promise<boolean>;
  /** Whether a folder of more files than a request carries between sections
   *  goes in parts, the asker asking again while the answer says `remaining`.
   *  Otherwise it is refused. */
  parts?: boolean;
};

/** What a move takes with it. */
type Picked = {
  kind: "document" | "folder";
  from: string;
  moving: Entry[];
  doc: Doc | null;
};

/** What a path names, as something that moves: a document whole — both
 *  versions and its comments — whatever extension it was named by, or a
 *  folder: every file under it, its `boards.json` as much as its documents. */
async function pick(index: Index, from: string, what: MoveAsk["what"]): Promise<Picked | Refusal> {
  const at = what === "folder" ? null : await locate(index, from, null);
  if (at instanceof Refusal) return at;
  if (at && docExists(at.doc)) {
    const doc = at.doc;
    return { kind: "document", from, moving: filesOf(doc), doc };
  }
  if (what !== "document") {
    const moving = await index.under(from);
    if (moving.length > 0) return { kind: "folder", from, moving, doc: null };
  }
  return new Refusal(404, `there is nothing at "${from}"`);
}

/** Where each file goes, and what the move is called. */
type Route = { plan: { fid: string; to: string }[]; label: { from: string; to: string } };

/** A path at or under the folder `from`, as it is once that folder is `to` —
 *  "" the top of a section. */
const rebased = (path: string, from: string, to: string): string => {
  const rest = path.slice(from.length);
  return to === "" ? rest.slice(1) : `${to}${rest}`;
};

/**
 * Where what was picked lands. `there` is everything already at the
 * destination — never the files being moved, which is what lets a rename
 * change only the case of a name — and the place has to be free of it. A
 * destination that is a folder means "into it" when the asker said so;
 * folders are spelled the way the place already spells them.
 */
async function route(there: Index, picked: Picked, to: string, into: boolean): Promise<Route | Refusal> {
  const { kind, from, moving, doc } = picked;
  const plan: Route["plan"] = [];
  let label: Route["label"];
  if (doc) {
    const stem = await there.spelled(into ? `${to}/${basename(doc.stem)}` : nameOf(to).stem);
    if (doc.md) plan.push({ fid: doc.md.fid, to: `${stem}${doc.md.file.path.slice(doc.stem.length)}` });
    if (doc.html) plan.push({ fid: doc.html.fid, to: `${stem}.html` });
    if (doc.meta) plan.push({ fid: doc.meta.fid, to: `${stem}${META_SUFFIX}` });
    if (doc.view) plan.push({ fid: doc.view.fid, to: `${stem}${VIEW_SUFFIX}` });
    label = { from: doc.stem, to: stem };
  } else {
    // The folder as it is spelled, which is not always how it was named.
    const folder = moving[0].file.path.slice(0, from.length);
    const dest = await there.spelled(into ? `${to}/${basename(folder)}` : to);
    if (`${dest.toLowerCase()}/`.startsWith(`${from.toLowerCase()}/`) && dest.toLowerCase() !== from.toLowerCase()) {
      return new Refusal(400, "a folder cannot be moved inside itself");
    }
    for (const e of moving) plan.push({ fid: e.fid, to: rebased(e.file.path, from, dest) });
    label = { from: folder, to: dest };
  }

  for (const step of plan) {
    // A sidecar and a view travel with their document; each is checked as the stem it belongs to.
    const part = partSuffixOf(step.to);
    const problem = pathProblem(part ? step.to.slice(0, -part.length) : step.to);
    if (problem) return new Refusal(400, problem);
  }
  // What is in the way, asked of every path at once: what is already at
  // each, and a file at any folder above one.
  const taken = (await there.atAll(plan.map((step) => step.to))).find((e): e is Entry => e !== null);
  if (taken) return new Refusal(409, `"${taken.file.path}" is already there`);
  const above = new Set<string>();
  for (const step of plan) {
    const segs = step.to.split("/");
    for (let i = 1; i < segs.length; i += 1) above.add(segs.slice(0, i).join("/"));
  }
  const inTheWay = (await there.atAll([...above])).find((e): e is Entry => e !== null);
  if (inTheWay) return new Refusal(409, `"${inTheWay.file.path}" is a file, so nothing can be put inside it`);
  // And a folder by any of their names. A folder's files land in one
  // folder, so what is already there is read once (a section's top, where
  // only a move across lands, file by file).
  const folders = kind === "document" || label.to === "" ? null : (await there.under(label.to)).map((e) => e.file.path.toLowerCase());
  for (const step of plan) {
    const prefix = `${step.to.toLowerCase()}/`;
    const isFolder = folders ? folders.some((key) => key.startsWith(prefix)) : await there.isFolder(step.to);
    if (isFolder) return new Refusal(409, `"${step.to}" is already a folder`);
  }
  if (kind === "document") {
    const already = await there.doc(label.to);
    if (docExists(already)) return new Refusal(409, `there is already a document at "${already.stem}"`);
  }
  return { plan, label };
}

/** Whether a share's folder is the moved folder, or beneath it. */
const within = (path: string, folder: string): boolean =>
  sameName(path, folder) || path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);

/** Move or rename a document or a folder inside one section. */
export async function moveWithin(tx: Tx, ask: MoveAsk): Promise<Record<string, unknown> | Refusal> {
  const index = tx.index;
  const picked = await pick(index, ask.from, ask.what);
  if (picked instanceof Refusal) return picked;
  const { kind, moving } = picked;

  const there = await without(index, moving.map((e) => e.fid));
  const routed = await route(there, picked, ask.to, await ask.into(index));
  if (routed instanceof Refusal) return routed;
  const { plan, label } = routed;
  // Two folders are never made one: after a move, everything under where a
  // folder went is what moved, which is how the links around it are written
  // (`Moved`, linkRewrite.ts).
  if (kind === "folder" && (await there.isFolder(label.to))) return new Refusal(409, `there is already a folder at "${label.to}"`);

  // A page is its file's, by id, so it moves with it.
  for (const step of plan) await tx.move(step.fid, step.to);
  if (kind === "folder") {
    tx.movedFolder(label.from);
    // What is shared from inside it sits where its folder now is.
    const mounts = await tx.mounts();
    for (const [id, mount] of Object.entries(mounts)) {
      if (!within(mount.dir, label.from)) continue;
      mounts[id] = { ...mount, dir: rebased(mount.dir, label.from, label.to), rev: mount.rev + 1, by: tx.by };
      tx.touch();
    }
  }
  return { kind, ...label, files: plan.length };
}

/** What a move between sections, or a copy, takes: what was picked, the
 *  bytes of each of its files as they were read, and how many files of a
 *  folder taken in parts are left for the next request. */
type Lifted = { picked: Picked; contents: Map<string, Uint8Array>; remaining: number };

/** As much of a folder as one request carries, in whole documents: a note
 *  never arrives ahead of its comments, or its html ahead of the note. By
 *  path, so every request that asks takes the same ones first. */
function firstPart(moving: readonly Entry[]): Entry[] {
  const documents = new Map<string, Entry[]>();
  for (const e of [...moving].sort((a, b) => (a.file.path < b.file.path ? -1 : 1))) {
    const path = e.file.path.toLowerCase();
    const part = partSuffixOf(path);
    const stem = part ? path.slice(0, -part.length) : nameOf(path).stem;
    documents.set(stem, [...(documents.get(stem) ?? []), e]);
  }
  const part: Entry[] = [];
  for (const files of documents.values()) {
    if (part.length > 0 && part.length + files.length > MAX_FILES_ACROSS) break;
    part.push(...files);
  }
  return part;
}

/** Read what `ask.from` names out of the section it is in. `limit` is what
 *  is said of one that is more files than a request carries, when it is not
 *  a folder that goes in parts. */
async function lift(source: Where, ask: MoveAsk, limit: (files: number) => string): Promise<Lifted | Refusal> {
  const ws = await openWorkspace(source.env);
  if (!ws) return new Refusal(404, "this domain holds no workspace yet");
  const whole = await pick(ws.tree(source), ask.from, ask.what);
  if (whole instanceof Refusal) return whole;
  const files = whole.moving.length;
  if (files > MAX_FILES_ACROSS && !(ask.parts && whole.kind === "folder")) return new Refusal(400, limit(files));
  const picked = files > MAX_FILES_ACROSS ? { ...whole, moving: firstPart(whole.moving) } : whole;
  const contents = new Map<string, Uint8Array>();
  for (const e of picked.moving) {
    const obj = await source.env.DATA.get(blobKey(e.fid, e.file.hash));
    if (!obj) return new Refusal(503, "its content has not finished syncing — try again in a moment");
    contents.set(e.fid, new Uint8Array(await obj.arrayBuffer()));
  }
  return { picked, contents, remaining: files - picked.moving.length };
}

/** Where what was lifted landed: what the change is called, and the id each
 *  file has there, by the id it had where it was read. */
type Landed = { label: Route["label"]; ids: [string, string][] };

/** What landed, for the mirror of the section it landed in: its text is in
 *  hand, and none of it is read back from the bucket (`Known`, search.ts).
 *  The same bytes, so the same hash, wherever they are written. */
function carried(lifted: Lifted, arrived: Committed<Landed>): Known {
  const known = new Map<string, string>();
  const decoder = new TextDecoder();
  const hashes = new Map(lifted.picked.moving.map((e) => [e.fid, e.file.hash]));
  for (const [was, fid] of arrived.value.ids) {
    const hash = hashes.get(was);
    const bytes = lifted.contents.get(was);
    if (hash && bytes) known.set(blobKey(fid, hash), decoder.decode(bytes));
  }
  return known;
}

/** Write what was lifted where it goes. A copy is a new file there, with an
 *  id of its own. A move keeps each file's id, so every link to it still
 *  finds it — as a Mac's own move between sections does (`moved_in`,
 *  engine/src/cloud/unit.rs): change both. Only when the section already
 *  has a file by that id, from a move that stopped half done, does it get
 *  a new one — unless every one of them is there by its id, with the bytes
 *  it has where it was, at the place this move puts it: that is this move
 *  landed already, by the same request sent again once Cloudflare stopped
 *  the first between its writes, and it goes on from there. `landing` is
 *  the move's last step before it is stored (`commit`'s `before`). */
function land(
  who: Mover,
  dest: Where,
  lifted: Lifted,
  ask: MoveAsk,
  dryRun: boolean,
  keep: boolean,
  landing?: (landed: Landed) => Promise<void>,
): Promise<Committed<Landed> | Refusal> {
  return commit(
    dest.env,
    who.by,
    async (tx) => {
      const index = tx.index;
      const { moving } = lifted.picked;
      const found = await index.files(moving.map((e) => e.fid));
      const here = new Map(found.flatMap((e) => (e ? [[e.fid, e.file] as const] : [])));
      const into = await ask.into(index);
      if (keep && moving.every((e) => here.get(e.fid)?.hash === e.file.hash)) {
        const routed = await route(await without(index, moving.map((e) => e.fid)), lifted.picked, ask.to, into);
        if (!(routed instanceof Refusal) && routed.plan.every((step) => sameName(here.get(step.fid)?.path ?? "", step.to))) {
          return { label: routed.label, ids: routed.plan.map((step): [string, string] => [step.fid, step.fid]) };
        }
      }
      const routed = await route(index, lifted.picked, ask.to, into);
      if (routed instanceof Refusal) return routed;
      const ids = new Map<string, string>();
      const revs = new Map(moving.map((e) => [e.fid, e.file.rev]));
      for (const step of routed.plan) {
        const fid = keep && !here.has(step.fid) ? step.fid : newFileId();
        ids.set(step.fid, fid);
        await tx.write(fid, step.to, lifted.contents.get(step.fid)!, contentTypeOf(step.to), fid === step.fid ? revs.get(step.fid) : 0);
      }
      return { label: routed.label, ids: [...ids] };
    },
    { dryRun, at: dest, before: landing },
  );
}

/** What a move between sections notes of itself as it goes (moves.ts):
 *  what it answers, before it lands where it goes; and the pages it takes
 *  out of where it was, as they will be where it went, before they are
 *  taken — null once they are there. */
export type MoveNotes = {
  landing(answer: Record<string, unknown>): Promise<void>;
  pages(answer: Record<string, unknown>, pages: [string, PublicEntry][] | null): Promise<void>;
};

/** Put pages where what they show went, at the addresses they had: each
 *  `entry.file` is the id of its file there. Answers the addresses that
 *  could not be, which stopped. */
export async function carryPages(who: Mover, dest: Where, pages: readonly [string, PublicEntry][]): Promise<string[]> {
  if (pages.length === 0) return [];
  const carried = await commit(
    dest.env,
    who.by,
    async (tx) => {
      const map = await tx.pages();
      const here = new Set((await tx.index.files(pages.map(([, entry]) => entry.file))).flatMap((e) => (e ? [e.fid] : [])));
      for (const [slug, entry] of pages) {
        if (!here.has(entry.file) || map[slug]?.file === entry.file) continue;
        map[slug] = entry;
        tx.touch();
      }
      return true;
    },
    { at: dest },
  );
  return carried instanceof Refusal ? pages.map(([slug]) => `${who.origin}/${slug}`).sort() : [];
}

/**
 * Copy a document or a folder, in its section or to another: every file of
 * it is written again where the copy goes, as a new file. A copy has no page
 * and no link of its own: both belong to the files it was made from.
 */
export async function copyTo(who: Mover, source: Where, dest: Where, ask: MoveAsk): Promise<Committed<Record<string, unknown>> | Refusal> {
  const lifted = await lift(
    source,
    ask,
    (files) => `that is ${files} files, and ${MAX_FILES_ACROSS} are copied at a time — copy it in parts, or in the Doklin app`,
  );
  if (lifted instanceof Refusal) return lifted;
  const arrived = await land(who, dest, lifted, ask, false, false);
  if (arrived instanceof Refusal) return arrived;
  await mirrorAfter({ env: dest.env, ctx: who.ctx }, arrived, carried(lifted, arrived));
  return { ...arrived, value: { kind: lifted.picked.kind, ...arrived.value.label, files: lifted.picked.moving.length } };
}

/**
 * Move something from one section to another: its files are written where
 * they go, and only then taken out of where they were — with a tombstone
 * that says where (`Tombstone.to`), so a Mac in both sections moves its copy
 * and a Mac that is not in the new one deletes its own outright. A failure
 * in between leaves the thing in both places, never in neither.
 *
 * A page keeps its address: the section it left gives the address up in the
 * write that removes the file, and the one it went to claims it after.
 */
export async function moveAcross(
  who: Mover,
  source: Where,
  dest: Where,
  ask: MoveAsk,
  dryRun = false,
  notes?: MoveNotes,
): Promise<Record<string, unknown> | Refusal> {
  const lifted = await lift(
    source,
    ask,
    (files) => `that is ${files} files, and ${MAX_FILES_ACROSS} move between sections at a time — move it in parts, or in the Doklin app`,
  );
  if (lifted instanceof Refusal) return lifted;
  const { picked } = lifted;

  const answerOf = ({ label }: Landed) => ({
    kind: picked.kind,
    ...label,
    files: picked.moving.length,
    ...(lifted.remaining > 0 ? { remaining: lifted.remaining } : {}),
  });
  // Where it goes, first.
  const arrived = await land(who, dest, lifted, ask, dryRun, true, notes && ((landed) => notes.landing(answerOf(landed))));
  if (arrived instanceof Refusal) return arrived;
  const { label } = arrived.value;
  const answer = answerOf(arrived.value);
  if (dryRun) return { ...answer, moved: false };
  await mirrorAfter({ env: dest.env, ctx: who.ctx }, arrived, carried(lifted, arrived));

  // Its pages go with it, at the addresses they had: as they will be where
  // it went, by the ids its files have there.
  const ids = new Map(arrived.value.ids);
  const there = (pages: readonly [string, PublicEntry][]): [string, PublicEntry][] =>
    pages.flatMap(([slug, entry]): [string, PublicEntry][] => {
      // The home page is chosen from Library.
      const { root: _root, ...kept } = entry;
      const fid = ids.get(entry.file);
      return fid ? [[slug, { ...(dest.space === "" ? entry : kept), file: fid }]] : [];
    });

  // Then out of where it was — as it was read: a file that changed meanwhile
  // is not removed, because what arrived is not what it now says.
  const left = await commit(source.env, who.by, async (tx) => {
    const found = await tx.index.files(picked.moving.map((e) => e.fid));
    for (const [i, e] of picked.moving.entries()) {
      const now = found[i]?.file;
      if (!now || now.hash !== e.file.hash || now.path !== e.file.path) {
        return new Refusal(
          409,
          `${label.from} changed while it was being moved, so it was left where it is — ${label.to} is a copy of how it was. Remove the copy and move it again.`,
        );
      }
    }
    const gone = new Set(picked.moving.map((e) => e.fid));
    const pages: [string, PublicEntry][] = [];
    const map = await tx.pages();
    for (const [slug, entry] of Object.entries(map)) {
      if (!gone.has(entry.file)) continue;
      pages.push([slug, entry]);
      delete map[slug];
      tx.touch();
    }
    for (const e of picked.moving) await tx.remove(e.fid, dest.space);
    return pages;
  }, { at: source, before: notes && ((pages) => (pages.length > 0 ? notes.pages(answer, there(pages)) : Promise.resolve())) });
  if (left instanceof Refusal) {
    if (left.status === 409) return left;
    return new Refusal(
      left.status,
      `${label.to} was written, and ${label.from} could not be taken out of where it was (${left.error}) — it is in both places. Remove ${label.from}.`,
    );
  }
  await mirrorAfter({ env: source.env, ctx: who.ctx }, left);

  // Its pages, where it went.
  const pages = there(left.value);
  const unpublished = await carryPages(who, dest, pages);
  if (pages.length > 0) await notes?.pages(answer, null);
  // Said, because nothing else would: an address stopped answering.
  return { ...answer, ...(unpublished.length > 0 ? { unpublished } : {}) };
}
