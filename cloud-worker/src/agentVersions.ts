// A note's earlier versions through the document API: the list of them, one
// read, and one put back.
//
//   GET  /api/agent/versions?path=                 {path, versions: [{rev, now?, at, by, byName?,
//                                                  agent?, size, name?, from?}]}, newest first,
//                                                  what the note says now at their head
//   GET  /api/agent/versions?path=&rev=n[&clean=1] the version's text, as a read of the note
//                                                  answers it (`GET doc`): `x-doklin-rev` is n,
//                                                  and `x-doklin-now` the revision it is at now
//   POST /api/agent/versions {path, to, dryRun?}   if-rev: <n>: put the version `to` back, as a
//                                                  change like any other → {path, rev, to, was}:
//                                                  the revision it made, and the one before it,
//                                                  which is a version from then on
//
// A version goes by the note's revision while it said that (noteVersions.ts):
// the number a read answers and `if-rev` takes, so there is none to learn.
// They are on a route of their own, never behind a flag of `doc`'s: a worker
// from before versions answers the route 404, which a client reads as "too
// old", where a flag it did not know would have answered what the note says
// now.
//
// An agent puts a version back though its text lacks comments that the note
// has now, which no write of content may (`markersKept`, agentDocs.ts): they
// are in the version it replaced, and the answer says so.

import { change, openTree, refuse, type Call } from "./agentCall";
import { content, fitAnswer, precondition } from "./agentDocs";
import { PersonDocs, shownNote } from "./agentLinks";
import { Refusal, type Tx } from "./commit";
import { docExists, locate, noDocument, type Doc, type Entry, type Index } from "./documents";
import { json, readJsonObject } from "./http";
import { listDirectory } from "./members";
import { NO_VERSION, noteHistory, putBack, readVersion, versionAt } from "./noteVersions";
import { mirrorAfter } from "./search";
import { spaceOf, type Where } from "./spaces";
import type { NoteHistory, NoteVersion } from "./wire";
import { dbOf } from "./workspace";
import { parseSpans, CRITIC_BLOCK_RE } from "../../src/criticMarkup";
import { documentName } from "../../src/docLinks";
import { parseEntityMeta } from "../../src/metaFile";
import { fitOf } from "../../src/viewFit";

type Note = Doc & { md: Entry };

/** The note a request names, by the name its person uses. */
async function noteAt(index: Index, path: string): Promise<Note | Refusal> {
  const at = await locate(index, path, null);
  if (at instanceof Refusal) return at;
  const { doc } = at;
  if (!docExists(doc)) return noDocument(index, path);
  if (at.asked === "html" || !doc.md) return new Refusal(400, `only a note has versions, and ${doc.stem} ${doc.md ? "was named by its html version" : "has only an html version"}`);
  return { ...doc, md: doc.md };
}

/** A note's history in every section the agent's person can open, and those
 *  sections. */
async function historyOf(c: Call, note: Note): Promise<{ history: NoteHistory; sections: Map<string, Where> } | Refusal> {
  const all = await c.places.all();
  if (all === null) return new Refusal(503, "this domain's database is not answering — try again in a moment");
  const sections = new Map<string, Where>(all.map((s) => [s.space, s]));
  const history = await noteHistory(await dbOf(c.env), [...sections.keys()], spaceOf(c.env), note.md.fid);
  return history ? { history, sections } : NO_VERSION;
}

/** What a version said, out of the section it was kept in. */
async function thenOf(found: { history: NoteHistory; sections: Map<string, Where> }, rev: number, stem: string) {
  const version = versionAt(found.history, rev);
  const where = version && found.sections.get(version.space);
  if (!version || !where) {
    return new Refusal(404, `no version of ${stem} is kept at revision ${rev} — \`doklin versions\` lists the ones that are`, { code: "no_version" });
  }
  const then = await readVersion(where, found.history.file, version);
  return then instanceof Refusal ? then : { version, where, then };
}

export async function getVersions(c: Call): Promise<Response> {
  const q = c.url.searchParams;
  const ws = await openTree(c);
  if (!ws) return refuse(new Refusal(404, "this domain holds no workspace yet"));
  const note = await noteAt(ws.index, q.get("path") ?? "");
  if (note instanceof Refusal) return refuse(note);
  const found = await historyOf(c, note);
  if (found instanceof Refusal) return refuse(found);

  const asked = q.get("rev");
  if (asked === null) {
    const people = new Map(((await listDirectory(c.env)) ?? []).map((p) => [p.id, p]));
    const said = (v: NoteVersion): Record<string, unknown> => {
      const who = people.get(v.by);
      return {
        rev: v.rev,
        ...(v.now ? { now: true } : {}),
        at: v.at,
        by: v.by,
        ...(who ? { byName: who.name } : {}),
        ...(v.by.startsWith("a-") ? { agent: true } : {}),
        size: v.size,
        ...(v.name ? { name: v.name } : {}),
        ...(v.from ? { from: v.from.rev } : {}),
      };
    };
    return json({ path: note.stem, versions: found.history.versions.map(said) });
  }
  if (!/^\d{1,15}$/.test(asked)) return refuse(new Refusal(400, "a version goes by a revision number, as `doklin versions` lists them"));
  const one = await thenOf(found, Number(asked), note.stem);
  if (one instanceof Refusal) return refuse(one);
  const { version, where, then } = one;
  // Its links as they are now, by the records its text had then.
  const records = then.meta === null ? [] : parseEntityMeta(then.meta).links;
  const person = new PersonDocs(c).own(ws.index);
  const entry: Entry = { fid: note.md.fid, file: { ...note.md.file, rev: version.rev, hash: version.hash, size: version.size } };
  const res = await content(
    where.env,
    entry,
    { kind: "document", path: note.stem, version: "md", htmlBehind: false, viewed: version.view !== undefined },
    q.get("clean") === "1",
    records.length > 0 ? (text) => shownNote(person, note.md.file.path, text, records) : null,
  );
  res.headers.set("x-doklin-now", String(note.md.file.rev));
  return res;
}

/** The comment threads a text has a place for. */
const threadsIn = (text: string): Set<string> =>
  new Set([...text.matchAll(CRITIC_BLOCK_RE)].map((m) => parseSpans(m[2]).id).filter((id): id is string => id !== null));

export async function postVersions(c: Call): Promise<Response> {
  const body = await readJsonObject(c.request);
  const to = body?.to;
  if (!body || typeof body.path !== "string" || typeof to !== "number" || !Number.isSafeInteger(to)) {
    return json({ error: "say which note, and which version to put back: {path, to}" }, 400);
  }
  const path = body.path;
  const pre = precondition(c.request, false);
  if (pre instanceof Refusal) return refuse(pre);
  const ws = await openTree(c);
  if (!ws) return refuse(new Refusal(404, "this domain holds no workspace yet"));
  const note = await noteAt(ws.index, path);
  if (note instanceof Refusal) return refuse(note);
  const found = await historyOf(c, note);
  if (found instanceof Refusal) return refuse(found);
  const one = await thenOf(found, to, note.stem);
  if (one instanceof Refusal) return refuse(one);
  const { then } = one;
  const text = new TextDecoder().decode(then.bytes);

  const dry = body.dryRun === true;
  const done = await change(
    c,
    async (tx: Tx) => {
      const now = await noteAt(tx.index, path);
      if (now instanceof Refusal) return now;
      const { rev } = now.md.file;
      if (pre !== rev) {
        const said =
          pre === null
            ? `say which version ${now.stem} is at, as you see it: --if-rev ${rev}. Then nothing newer is replaced without you knowing`
            : `${now.stem} moved on: it is at version ${rev} now. Look at it, then revert with --if-rev ${rev}`;
        return new Refusal(409, said, { rev, ...(pre === null ? { code: "needs_rev" } : {}) });
      }
      const said = (await tx.readText(now.md.fid)) ?? "";
      const kept = threadsIn(text);
      const left = [...threadsIn(said)].filter((id) => !kept.has(id)).length;
      const { md, view } = await putBack(tx, now, then);
      const viewText = view ?? now.view ? await tx.readText((view ?? now.view)!.fid) : null;
      const notes =
        left === 0
          ? []
          : [`${left === 1 ? "A comment" : `${left} comments`} made since version ${to} ${left === 1 ? "is" : "are"} on words it does not have: ${left === 1 ? "it is" : "they are"} still in version ${now.md.file.rev}.`];
      return {
        kind: "document",
        path: now.stem,
        rev: md.file.rev,
        size: md.file.size,
        to,
        was: now.md.file.rev,
        ...(md.file.rev === now.md.file.rev ? { unchanged: true } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        ...(viewText === null ? {} : { view: fitAnswer(fitOf(viewText, text, documentName(md.file.path))) }),
      };
    },
    dry,
  );
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  return json({ ...done.value, ...(done.wrote ? {} : { written: false }) });
}
