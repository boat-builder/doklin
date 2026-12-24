// Comments, as threads.
//
//   GET    /api/agent/comments?path=
//   POST   /api/agent/comments           {path, on, body, v?, dryRun?}   start a thread
//                                        {path, thread, body, dryRun?}   answer one
//   DELETE /api/agent/comments?path=&thread=[&dry=1]
//
// A comment is a line of plain words in which two things are read: a
// mention, `@` and a person's name (agentPeople.ts), and a link to a
// document, written as a note writes one (agentLinks.ts).
//
// Nothing about where comments live changes for an agent: a markdown thread
// is still a marker in the text (`{==words==}{>>#id<<}`) with its conversation
// in the sidecar, and an html thread is still wholly in the sidecar, on words
// of the page or on a part of it (src/metaFile.ts, src/htmlComments.ts). What changes is that
// the agent never sees either half. It names a document and some words, and
// the worker writes the marker and the record in one write of the file list — so a
// thread can never be half-made.

import { change, notBound, openTree, refuse, type Call } from "./agentCall";
import { documentAt } from "./agentDocs";
import { PersonDocs, commentLinks, commentLinksWritten, sectionOfCall, type From } from "./agentLinks";
import { mentionsBefore, peopleWritten } from "./agentPeople";
import { AGAIN_MS, sentAgain } from "./changes";
import { Refusal, newFileId, type Tx } from "./commit";
import { askedVersion, versionFlag, type Doc, type Version } from "./documents";
import { json, readJsonObject } from "./http";
import { ANCHOR_TEXT_LEN } from "../../src/htmlComments";
import { elementsStartingWith, elementsWithId, idsAround, normalizeText, placeOf, readPage, type HtmlElement } from "./htmlText";
import { blobKey, contentTypeOf } from "./layout";
import { listDirectory } from "./members";
import { tellAfter } from "./notifications";
import { mirrorAfter } from "./search";
import { spaceOf } from "./spaces";
import { readTagList } from "./tagList";
import { wasTagged } from "./webhooks";
import { dbOf } from "./workspace";
import type { DirectoryEntry } from "./wire";
import { keyedLines, type TagDef } from "../../src/tags";
import {
  CRITIC_BLOCK_RE,
  newThreadId,
  parseSpans,
  sanitizeAuthor,
  sanitizeBody,
  type CommentEntry,
} from "../../src/criticMarkup";
import {
  META_SUFFIX,
  emptyMeta,
  extractMarkdown,
  markerIds,
  metaIsEmpty,
  parseEntityMeta,
  serializeEntityMeta,
  type EntityMeta,
  type MdThread,
} from "../../src/metaFile";

export type Thread = {
  id: string;
  version: Version;
  /** The text it is on: the marked words; on a page, its words, or the start of the part it is on. */
  on: string;
  /** Markdown only: the line its marker is on, 1-based. */
  line?: number;
  /** Html only: the part it is on, or the part its words are in. */
  tag?: string;
  /** Its place is gone — the marker was removed, or the page's file has neither its words nor its part. */
  orphaned?: true;
  /** Each comment as it was written; `links`, where it links documents:
   *  what each opens now (`commentLinks`, agentLinks.ts). */
  comments: { author: string; at: number; body: string; links?: From[] }[];
};

const entries = (comments: readonly CommentEntry[]): Thread["comments"] =>
  comments.map((c) => ({ author: c.author, at: c.at, body: c.body }));

const lineAt = (text: string, index: number): number => {
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < index; i = text.indexOf("\n", i + 1)) line += 1;
  return line;
};

/**
 * A document's markdown threads as they are stored: bare markers in the text,
 * bodies in the sidecar. Hand-written CriticMarkup — spans with no `#id` — is
 * given its id and its record the way the app's save gives them
 * (`extractMarkdown`), so a comment somebody typed is a thread here too.
 */
function storedThreads(md: string, meta: EntityMeta): { md: string; mthreads: MdThread[] } {
  const extracted = extractMarkdown(md);
  const held = new Set(meta.mthreads.map((t) => t.id));
  return { md: extracted.md, mthreads: [...meta.mthreads, ...extracted.mthreads.filter((t) => !held.has(t.id))] };
}

/** Every CriticMarkup block in a text: where it is, and the words it wraps. */
function blocksOf(md: string): { index: number; end: number; anchor: string; spans: string }[] {
  const out: { index: number; end: number; anchor: string; spans: string }[] = [];
  const re = new RegExp(CRITIC_BLOCK_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    out.push({ index: m.index, end: m.index + m[0].length, anchor: m[1], spans: m[2] });
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  return out;
}

/**
 * Every thread on a document, both versions. Pure: the texts in, the threads
 * out. `md` and `html` are null when the document has no such version — a
 * thread recorded for a version that is gone reads as orphaned. The iPhone
 * lists a document's threads the same way (Threads.swift,
 * `DocumentComments.threads`) — change both.
 */
export function threadsOf(md: string | null, html: string | null, meta: EntityMeta): Thread[] {
  const out: Thread[] = [];

  if (md !== null) {
    const stored = storedThreads(md, meta);
    const bodies = new Map(stored.mthreads.map((t) => [t.id, t.comments]));
    const raw = blocksOf(md);
    const bare = blocksOf(stored.md);
    const seen = new Set<string>();
    bare.forEach((block, i) => {
      const parsed = parseSpans(block.spans);
      const id = parsed.id;
      if (id === null || seen.has(id) || !bodies.has(id)) return;
      seen.add(id);
      out.push({
        id,
        version: "md",
        on: block.anchor,
        ...(raw.length === bare.length ? { line: lineAt(md, raw[i].index) } : {}),
        comments: entries(bodies.get(id) ?? []),
      });
    });
    const marked = markerIds(stored.md);
    for (const t of meta.mthreads) {
      if (!marked.has(t.id)) out.push({ id: t.id, version: "md", on: "", orphaned: true, comments: entries(t.comments) });
    }
  } else {
    for (const t of meta.mthreads) out.push({ id: t.id, version: "md", on: "", orphaned: true, comments: entries(t.comments) });
  }

  // A thread is gone when the file has neither its words nor its part, and
  // the file can say so (`placeOf`): what a page's script builds is not in it.
  const page = html !== null && meta.hthreads.length > 0 ? readPage(html) : null;
  for (const t of meta.hthreads) {
    const place = page ? placeOf(page, t.anchor) : { level: 0, known: true };
    out.push({
      id: t.id,
      version: "html",
      on: t.anchor.quote ?? t.anchor.text,
      tag: t.anchor.tag,
      ...(place.level === 0 && place.known ? { orphaned: true as const } : {}),
      comments: entries(t.comments),
    });
  }
  return out;
}

/* ---------- Reading ---------- */

export async function getComments(c: Call): Promise<Response> {
  const { env, url } = c;
  const path = url.searchParams.get("path") ?? "";
  const ws = await openTree(c);
  if (!ws) return notBound();
  const doc = await documentAt(ws.index, path);
  if (doc instanceof Refusal) return refuse(doc);
  const text = async (e: Doc["md"]): Promise<string | null> => {
    if (!e) return null;
    const obj = await env.DATA.get(blobKey(e.fid, e.file.hash));
    return obj ? obj.text() : null;
  };
  const meta = doc.meta ? parseEntityMeta((await text(doc.meta)) ?? "") : emptyMeta();
  const [md, html] = await Promise.all([text(doc.md), meta.hthreads.length > 0 ? text(doc.html) : Promise.resolve(null)]);
  const threads = threadsOf(md, html, meta);
  // A comment's words are as it was written; what its links open now is
  // said beside them.
  const said = threads.flatMap((t) => t.comments);
  const links = await commentLinks(new PersonDocs(c).own(ws.index), placeOfDoc(doc), said.map((s) => s.body), meta.links);
  said.forEach((s, i) => {
    if (links[i].length > 0) s.links = links[i];
  });
  return json({ path: doc.stem, threads });
}

/** Where a document is, as its person names it: what the links of its
 *  comments start from. Its two versions are in one folder. */
const placeOfDoc = (doc: Doc): string => (doc.md ?? doc.html)?.file.path ?? doc.stem;

/* ---------- Where a new markdown thread may sit ----------
   The iPhone places a person's comment by the same rule
   (ios/DoklinKit/Sources/DoklinKit/Comments/Threads.swift, `Placing`) — change both. */

/** Why these words cannot carry a comment, whatever the text — or null. */
export function anchorProblem(on: string): string | null {
  if (on === "") return "say which words the comment is on";
  if (/[\r\n]/.test(on)) return "a comment sits on words within one paragraph — quote text from a single line";
  // The marker has to land inside one run of plain text: the app reads
  // markers out of text, never across a formatting boundary.
  if (/[*`[\]<>|\\{}]|~~/.test(on) || /(^|[\s(])_|_($|[\s).,;:!?])/.test(on)) {
    return "quote plain words — without formatting marks such as **, backticks, links or table bars";
  }
  return null;
}

/** Stretches of a markdown text no marker may be written into, with why. */
function closedRanges(md: string): { from: number; to: number; why: string }[] {
  const out: { from: number; to: number; why: string }[] = [];
  const add = (re: RegExp, why: string): void => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(md)) !== null) {
      out.push({ from: m.index, to: m.index + m[0].length, why });
      if (re.lastIndex === m.index) re.lastIndex += 1;
    }
  };
  const front = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(md);
  if (front) out.push({ from: 0, to: front[0].length, why: "the frontmatter at the top" });
  // A fence with no end runs to the end of the text: `(?![\s\S])`, not `$`,
  // which under the m flag is the end of any line.
  add(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|(?![\s\S]))/gm, "a code block");
  add(/`[^`\n]+`/g, "code");
  add(/\]\([^)\n]*\)/g, "a link's address");
  add(/<[^>\n]+>/g, "an html tag");
  add(/https?:\/\/[^\s)>\]]+/g, "a link's address");
  add(/\{==[\s\S]+?==\}(?:\{>>[\s\S]*?<<\})*/g, "an existing comment");
  add(/\{>>[\s\S]*?<<\}/g, "an existing comment");
  return out;
}

type Occurrence = { line: number; text: string; inside?: string };

/**
 * The one place in a markdown text where `on` can be marked. The words must
 * occur exactly once outside anything a marker would break — code, a link's
 * address, the frontmatter, another comment. Anything else is refused with
 * every occurrence listed, so the caller can quote more of the sentence.
 */
export function placeForMarker(md: string, on: string, name: string): number | Refusal {
  const closed = closedRanges(md);
  const found: (Occurrence & { index: number })[] = [];
  for (let i = md.indexOf(on); i >= 0; i = md.indexOf(on, i + on.length)) {
    const lineStart = md.lastIndexOf("\n", i - 1) + 1;
    const lineEnd = md.indexOf("\n", i);
    const lineText = md.slice(lineStart, lineEnd < 0 ? md.length : lineEnd);
    const blocker = closed.find((r) => i < r.to && i + on.length > r.from);
    // Words that open a line and begin with a block mark would take the mark
    // inside the marker with them, and the line would stop being a heading.
    const opensLine = md.slice(lineStart, i).trim() === "" && /^(#{1,6}\s|[-+]\s|\d+[.)]\s|>|={3,}|-{3,})/.test(on);
    found.push({
      index: i,
      line: lineAt(md, i),
      text: lineText.trim().slice(0, 160),
      ...(blocker ? { inside: blocker.why } : opensLine ? { inside: "a heading or list mark — quote the words after it" } : {}),
    });
  }
  const open = found.filter((f) => f.inside === undefined);
  if (open.length === 1) return open[0].index;
  // One row a line: a word that occurs four times in a sentence is one place to look.
  const occurrences: Occurrence[] = [];
  for (const { index: _index, ...rest } of found) {
    if (occurrences.length < 20 && !occurrences.some((o) => o.line === rest.line && o.inside === rest.inside)) occurrences.push(rest);
  }
  // Words that are not there are not found; words that are there but cannot
  // carry a comment, or are there more than once, are a conflict with the
  // text as it stands. `edit --find` draws the same line.
  if (found.length === 0) {
    return new Refusal(404, `"${on}" does not occur in the markdown of ${name} — quote the words exactly as reading it shows them`, {
      code: "anchor",
      occurrences,
    });
  }
  if (open.length === 0) {
    return new Refusal(409, `"${on}" only occurs inside ${found[0].inside} in ${name} — a comment needs words in ordinary text`, {
      code: "anchor",
      occurrences,
    });
  }
  return new Refusal(409, `"${on}" occurs ${open.length} times in ${name} — quote more of the sentence, so that it occurs once`, {
    code: "anchor",
    occurrences,
  });
}

/* ---------- Changing ---------- */

/** The document's sidecar and markdown as a change starts from them, with
 *  hand-written comments given their records (`storedThreads`) — so every
 *  change below works on bare markers and sidecar records only. */
async function openThreads(tx: Tx, doc: Doc): Promise<{ md: string | null; meta: EntityMeta } | Refusal> {
  const meta = doc.meta ? parseEntityMeta((await tx.readText(doc.meta.fid)) ?? "") : emptyMeta();
  if (!doc.md) return { md: null, meta };
  const md = await tx.readText(doc.md.fid);
  if (md === null) return new Refusal(503, "its content has not finished syncing — try again in a moment");
  const stored = storedThreads(md, meta);
  return { md: stored.md, meta: { ...meta, mthreads: stored.mthreads } };
}

/** Store what a change left: the markdown when it changed, and the sidecar —
 *  created when there is now something to keep, removed when there is not. */
async function saveThreads(tx: Tx, doc: Doc, md: string | null, meta: EntityMeta): Promise<void> {
  const encode = (s: string): Uint8Array => new TextEncoder().encode(s);
  if (doc.md && md !== null) await tx.write(doc.md.fid, doc.md.file.path, encode(md), contentTypeOf(doc.md.file.path));
  if (metaIsEmpty(meta)) {
    if (doc.meta) await tx.remove(doc.meta.fid);
    return;
  }
  const path = doc.meta?.file.path ?? `${doc.stem}${META_SUFFIX}`;
  await tx.write(doc.meta?.fid ?? newFileId(), path, encode(serializeEntityMeta(meta)), contentTypeOf(path));
}

/** An id no thread on this document has. */
function freshThreadId(md: string | null, meta: EntityMeta): string {
  const taken = new Set([...meta.mthreads.map((t) => t.id), ...meta.hthreads.map((t) => t.id)]);
  for (;;) {
    const id = newThreadId();
    if (!taken.has(id) && !(md ?? "").includes(`#${id}`)) return id;
  }
}

export async function postComment(c: Call): Promise<Response> {
  const { request, who } = c;
  const body = await readJsonObject(request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const path = typeof body.path === "string" ? body.path : "";
  const said = typeof body.body === "string" ? sanitizeBody(body.body) : "";
  if (!said) return json({ error: "a comment needs something to say" }, 400);
  const thread = typeof body.thread === "string" ? body.thread.replace(/^#/, "").trim() : "";
  const on = typeof body.on === "string" ? body.on.trim() : "";
  if (!thread && !on) return json({ error: "say which words the comment is on, or which thread it answers" }, 400);
  const flag = versionFlag(body.v);
  if (flag instanceof Refusal) return refuse(flag);
  // A new thread is on one version: the one the flag names, or the one the
  // path was typed with — `plan.html` means the page, as it does to a read.
  const asked = thread ? null : askedVersion(path, flag);
  if (asked instanceof Refusal) return refuse(asked);

  // Read once for every attempt, and only for a comment with an `@` in it.
  let everyone: Promise<DirectoryEntry[] | null> | undefined;
  const directory = (): Promise<DirectoryEntry[] | null> => (everyone ??= listDirectory(c.env));
  let listed: Promise<TagDef[]> | undefined;
  const tagList = (): Promise<TagDef[]> => (listed ??= readTagList(c.env));
  // The documents its person can open, for a comment that links one: read
  // once for every attempt too, but for the comment's own section.
  const person = new PersonDocs(c);
  const done = await change(c, async (tx) => {
    const doc = await documentAt(tx.index, path);
    if (doc instanceof Refusal) return doc;
    const open = await openThreads(tx, doc);
    if (open instanceof Refusal) return open;
    // Its person tags keep their records through a comment's write.
    const list = open.md !== null && keyedLines(open.md).length > 0 ? await tagList() : [];
    const before = mentionsBefore(open, list);
    // To the second: the markdown form of a thread keeps no finer time
    // (criticMarkup.ts, `formatEntry`), so a record stamped more finely would
    // differ from its own round trip — and the app's next save of the
    // document would rewrite the sidecar to say so.
    const entry: CommentEntry = { author: sanitizeAuthor(who.name), at: Math.floor(tx.now / 1000) * 1000, body: said };
    // The same comment sent again is not said twice.
    const again = sentAgain(c.request) ? saidAgain(doc, open, thread ? { thread } : { on, version: asked ?? (doc.md ? "md" : "html") }, entry) : null;
    if (again) return { answer: again, told: null };
    const value = thread ? reply(doc, open, thread, entry) : await start(tx, doc, open, on, asked, entry);
    if (value instanceof Refusal) return value;
    // The people the comment mentions (agentPeople.ts), told of its document.
    const people = await peopleWritten(directory, before, { md: value.md, meta: open.meta }, said, list);
    open.meta.people = people.records;
    // The documents it links (agentLinks.ts).
    const linked = await commentLinksWritten(person.own(tx.index), { path: placeOfDoc(doc), section: sectionOfCall(c) }, open.meta, said);
    open.meta.links = linked.records;
    await saveThreads(tx, doc, value.md, open.meta);
    const file = doc.md?.fid ?? doc.html?.fid;
    return {
      answer: { ...value.answer, ...people.answer, ...(linked.links.length > 0 ? { links: linked.links } : {}) },
      told: file !== undefined && (thread || people.told.length > 0) ? { file, people: people.told, tagged: people.tagged } : null,
    };
  }, body.dryRun === true);
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  const { answer, told } = done.value;
  if (done.wrote && told) {
    const space = spaceOf(c.env);
    // Its own person, when they tagged it in the thread it answers.
    const asked = thread && !c.auth.agent?.workspace && (await wasTagged(await dbOf(c.env), who.id, space, told.file, thread));
    await tellAfter(c, c.auth, [{ space, ...told, ...(asked ? { answers: c.auth.memberId } : {}) }]);
  }
  return json({ ...answer, ...(done.wrote ? {} : { written: false }) }, thread || !done.wrote ? 200 : 201);
}

type Changed = { md: string | null; answer: Record<string, unknown> };

/**
 * A comment asked again: the agent's same words a moment ago (`AGAIN_MS`),
 * the last of the thread it answers — or, for a new thread, the one comment
 * of a thread on the same words. That is the comment sent again: its answer
 * never reached the agent, because Cloudflare stopped the request after it
 * had landed. Answered as it was; null when there is no such comment.
 */
function saidAgain(
  doc: Doc,
  open: { md: string | null; meta: EntityMeta },
  at: { thread: string } | { on: string; version: Version },
  entry: CommentEntry,
): Record<string, unknown> | null {
  const same = (c: CommentEntry | undefined): boolean =>
    c !== undefined && c.author === entry.author && c.body === entry.body && c.at >= entry.at - AGAIN_MS;
  if ("thread" in at) {
    const md = open.meta.mthreads.find((t) => t.id === at.thread);
    const found = md ?? open.meta.hthreads.find((t) => t.id === at.thread);
    return found && same(found.comments.at(-1))
      ? { path: doc.stem, thread: at.thread, version: md ? "md" : "html", comments: found.comments.length }
      : null;
  }
  const alone = (t: { comments: readonly CommentEntry[] }): boolean => t.comments.length === 1 && same(t.comments[0]);
  if (at.version === "md") {
    if (open.md === null) return null;
    for (const m of open.md.matchAll(new RegExp(CRITIC_BLOCK_RE.source, "g"))) {
      const id = parseSpans(m[2]).id;
      const t = id === null || m[1] !== at.on ? undefined : open.meta.mthreads.find((t) => t.id === id);
      if (t && alone(t)) return { path: doc.stem, thread: t.id, version: "md", on: at.on, line: lineAt(open.md, m.index) };
    }
    return null;
  }
  const byId = /^#(\S+)$/.exec(at.on.trim());
  const words = normalizeText(at.on);
  const t = open.meta.hthreads.find(
    (t) => alone(t) && (byId ? (t.anchor.ids ?? []).includes(byId[1]) : normalizeText(t.anchor.text).startsWith(words)),
  );
  return t ? { path: doc.stem, thread: t.id, version: "html", on: t.anchor.text, tag: t.anchor.tag } : null;
}

function reply(doc: Doc, open: { md: string | null; meta: EntityMeta }, id: string, entry: CommentEntry): Changed | Refusal {
  const md = open.meta.mthreads.find((t) => t.id === id);
  const html = md ? undefined : open.meta.hthreads.find((t) => t.id === id);
  const found = md ?? html;
  if (!found) return new Refusal(404, `${doc.stem} has no thread #${id}`);
  found.comments = [...found.comments, entry];
  return { md: open.md, answer: { path: doc.stem, thread: id, version: md ? "md" : "html", comments: found.comments.length } };
}

async function start(
  tx: Tx,
  doc: Doc,
  open: { md: string | null; meta: EntityMeta },
  on: string,
  asked: Version | null,
  entry: CommentEntry,
): Promise<Changed | Refusal> {
  const version: Version = asked ?? (doc.md ? "md" : "html");
  const id = freshThreadId(open.md, open.meta);

  if (version === "md") {
    if (!doc.md || open.md === null) return new Refusal(404, `${doc.stem} has no markdown version — comment on its html with --html`);
    const problem = anchorProblem(on);
    if (problem) return new Refusal(400, problem);
    const at = placeForMarker(open.md, on, doc.stem);
    if (at instanceof Refusal) return at;
    const md = `${open.md.slice(0, at)}{==${on}==}{>>#${id}<<}${open.md.slice(at + on.length)}`;
    open.meta.mthreads = [...open.meta.mthreads, { id, comments: [entry] }];
    return { md, answer: { path: doc.stem, thread: id, version, on, line: lineAt(open.md, at) } };
  }

  if (!doc.html) return new Refusal(404, `${doc.stem} has no html version`);
  const html = await tx.readText(doc.html.fid);
  if (html === null) return new Refusal(503, "its content has not finished syncing — try again in a moment");
  // An html thread an agent starts sits on an element: the one whose text
  // begins with the words, or the one with an id (`#name`) — the handle for
  // a picture or a drawing, which has no words to begin with.
  const page = readPage(html);
  const byId = /^#(\S+)$/.exec(on.trim());
  let hits: HtmlElement[];
  if (byId) {
    hits = elementsWithId(page.elements, byId[1]);
    if (hits.length !== 1) {
      return new Refusal(
        hits.length === 0 ? 404 : 409,
        hits.length === 0
          ? `nothing on the html page of ${doc.stem} has the id "${byId[1]}" — give an element's id after the #, or its opening words`
          : `${hits.length} elements on the html page of ${doc.stem} have the id "${byId[1]}" — give the opening words of the one you mean`,
        { code: "anchor", candidates: hits.slice(0, 20).map((el) => ({ tag: el.tag, text: el.text })) },
      );
    }
  } else {
    hits = elementsStartingWith(page.elements, on);
    if (hits.length !== 1) {
      const candidates = hits.slice(0, 20).map((el) => ({ tag: el.tag, text: el.text }));
      return new Refusal(
        hits.length === 0 ? 404 : 409,
        hits.length === 0
          ? `nothing on the html page of ${doc.stem} begins with "${normalizeText(on).slice(0, ANCHOR_TEXT_LEN)}" — give the opening words of a heading, a paragraph or a list item, or an element's id as #id`
          : `${hits.length} elements on the html page of ${doc.stem} begin with those words — give more of them`,
        { code: "anchor", candidates },
      );
    }
  }
  const el = hits[0];
  const ids = idsAround(page.elements, el);
  const anchor = { path: "", tag: el.tag, text: el.text, ...(ids.length > 0 ? { ids } : {}) };
  open.meta.hthreads = [...open.meta.hthreads, { id, anchor, comments: [entry] }];
  return { md: open.md, answer: { path: doc.stem, thread: id, version, on: el.text, tag: el.tag } };
}

export async function deleteComment(c: Call): Promise<Response> {
  const { url } = c;
  const path = url.searchParams.get("path") ?? "";
  const id = (url.searchParams.get("thread") ?? "").replace(/^#/, "").trim();
  if (!id) return json({ error: "say which thread" }, 400);

  const done = await change(c, async (tx) => {
    const doc = await documentAt(tx.index, path);
    if (doc instanceof Refusal) return doc;
    const open = await openThreads(tx, doc);
    if (open instanceof Refusal) return open;
    const { meta } = open;
    let md = open.md;
    let version: Version;
    if (meta.mthreads.some((t) => t.id === id)) {
      version = "md";
      meta.mthreads = meta.mthreads.filter((t) => t.id !== id);
      // The marker goes with the thread: the words it wrapped stay.
      if (md !== null) {
        md = md.replace(new RegExp(CRITIC_BLOCK_RE.source, "g"), (whole, anchor: string, spans: string) =>
          parseSpans(spans).id === id ? anchor : whole,
        );
      }
    } else if (meta.hthreads.some((t) => t.id === id)) {
      version = "html";
      meta.hthreads = meta.hthreads.filter((t) => t.id !== id);
    } else {
      return new Refusal(404, `${doc.stem} has no thread #${id}`);
    }
    await saveThreads(tx, doc, md, meta);
    return { path: doc.stem, thread: id, version };
  }, url.searchParams.get("dry") === "1");
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  return json({ ...done.value, removed: done.wrote });
}
