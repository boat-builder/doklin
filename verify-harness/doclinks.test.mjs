// Unit tests for links written inside a note (src/docLinks.ts): resolving
// one to a path on disk, what deliberately doesn't resolve and what a ".."
// may not reach; and in a workspace, the record a link to a document is
// filed under, the path between two notes, resolving by id or by path, the
// words a named link shows, and what a save writes; the links a comment's
// words write, what a pick in a comment's box writes and files, the records
// a sidecar holds for its comments' links, and what a comment shows
// (src/commentWords.ts); a *Copy link* as src/pageLink.ts makes and reads
// one; the inline links of a note's markdown, as the worker finds them
// (cloud-worker/src/noteLinks.ts); and what a move does to a note's links
// (cloud-worker/src/movedLinks.ts). Run:
//
//   node verify-harness/doclinks.test.mjs
//
// (Compiles the module through vite, mirroring metafile.test.mjs.)
import { build } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = await build({
  configFile: false,
  logLevel: "warn",
  build: {
    write: false,
    target: "es2022",
    lib: { entry: path.join(repoRoot, "src", "docLinks.ts"), formats: ["es"], fileName: "dl" },
  },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const {
  linkTargetPath,
  normalizePath,
  linkKey,
  keyTarget,
  relativePath,
  hrefOf,
  markdownDestination,
  documentName,
  linkWords,
  indexDocuments,
  resolveLink,
  shownWords,
  linksToSave,
  shownLink,
  recordsLine,
  splitLinkRecords,
  sectionOf,
  folderWithin,
  sectionName,
  whoCanOpen,
  pickNotice,
  documentsFor,
  linksInWords,
  wordsLink,
  wordsRecord,
  linksForSidecar,
} = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
// What a comment shows of its words (src/commentWords.ts).
const wordsOut = await build({
  configFile: false,
  logLevel: "warn",
  build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, "src", "commentWords.ts"), formats: ["es"], fileName: "cw" } },
});
const wordsChunk = (Array.isArray(wordsOut) ? wordsOut[0] : wordsOut).output.find((o) => o.type === "chunk");
const { wordsParts, linkToFollow } = await import(`data:text/javascript,${encodeURIComponent(wordsChunk.code)}`);
// A *Copy link* (src/pageLink.ts), which the worker's pages read too.
const pageOut = await build({
  configFile: false,
  logLevel: "warn",
  build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, "src", "pageLink.ts"), formats: ["es"], fileName: "pl" } },
});
const pageChunk = (Array.isArray(pageOut) ? pageOut[0] : pageOut).output.find((o) => o.type === "chunk");
const { pageLinkOf, pageLinkUrl } = await import(`data:text/javascript,${encodeURIComponent(pageChunk.code)}`);
// The links of a note's markdown as the worker finds them, which the engine
// finds too (engine/src/links.rs).
const noteOut = await build({
  configFile: false,
  logLevel: "warn",
  build: {
    write: false,
    target: "es2022",
    lib: { entry: path.join(repoRoot, "cloud-worker", "src", "noteLinks.ts"), formats: ["es"], fileName: "nl" },
  },
});
const noteChunk = (Array.isArray(noteOut) ? noteOut[0] : noteOut).output.find((o) => o.type === "chunk");
const { linksIn, replaced } = await import(`data:text/javascript,${encodeURIComponent(noteChunk.code)}`);
// What a move does to a note's links, which the engine says too
// (engine/src/links/moved.rs).
const movedOut = await build({
  configFile: false,
  logLevel: "warn",
  build: {
    write: false,
    target: "es2022",
    lib: { entry: path.join(repoRoot, "cloud-worker", "src", "movedLinks.ts"), formats: ["es"], fileName: "ml" },
  },
});
const movedChunk = (Array.isArray(movedOut) ? movedOut[0] : movedOut).output.find((o) => o.type === "chunk");
const { afterMove } = await import(`data:text/javascript,${encodeURIComponent(movedChunk.code)}`);

const NOTE = "/Users/me/notes/projects/plan.md";

/* ---------- relative links resolve against the note ---------- */
{
  assert.equal(
    linkTargetPath("./other.md", NOTE),
    "/Users/me/notes/projects/other.md",
  );
  assert.equal(linkTargetPath("other.md", NOTE), "/Users/me/notes/projects/other.md");
  assert.equal(linkTargetPath("../inbox/x.md", NOTE), "/Users/me/notes/inbox/x.md");
  assert.equal(
    linkTargetPath("sub/deep/../x.md", NOTE),
    "/Users/me/notes/projects/sub/x.md",
  );
  // An absolute target ignores the note's location.
  assert.equal(linkTargetPath("/tmp/scratch.md", NOTE), "/tmp/scratch.md");
  // file:// urls are paths in disguise.
  assert.equal(linkTargetPath("file:///tmp/scratch.md", NOTE), "/tmp/scratch.md");
}

/* ---------- percent escapes, fragments, queries ---------- */
{
  assert.equal(
    linkTargetPath("./my%20note.md", NOTE),
    "/Users/me/notes/projects/my note.md",
  );
  // The document is as far as we go — the fragment inside it is dropped.
  assert.equal(
    linkTargetPath("./other.md#a-section", NOTE),
    "/Users/me/notes/projects/other.md",
  );
  assert.equal(linkTargetPath("./other.md?v=2", NOTE), "/Users/me/notes/projects/other.md");
  // A stray percent must not throw — take the path as written.
  assert.equal(linkTargetPath("./100%.md", NOTE), "/Users/me/notes/projects/100%.md");
}

/* ---------- what is deliberately not a path ---------- */
{
  for (const href of [
    "https://example.com/docs",
    "http://example.com",
    "mailto:hi@example.com",
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "doklin://open",
  ]) {
    assert.equal(linkTargetPath(href, NOTE), null, href);
  }
  // Nothing to resolve against: a relative link inside an untitled note.
  assert.equal(linkTargetPath("./other.md", null), null);
  // Empty / fragment-only hrefs (in-document anchors never get here anyway).
  assert.equal(linkTargetPath("", NOTE), null);
  assert.equal(linkTargetPath("#section", NOTE), null);
}

/* ---------- normalizePath: "." and ".." fold like the filesystem ---------- */
{
  assert.equal(normalizePath("/a/b/../c"), "/a/c");
  assert.equal(normalizePath("/a/./b//c/"), "/a/b/c");
  // ".." can't climb out of an absolute root — it stops there rather than
  // producing a path that means something else.
  assert.equal(normalizePath("/a/../../b"), "/b");
  // On a relative path there's nothing to stop at, so a leading ".." is kept
  // (an honestly unopenable path, not a wrong one).
  assert.equal(normalizePath("../../b"), "../../b");
  assert.equal(normalizePath("a/../../b"), "../b");
}

/* ---------- The cases the iPhone's port and the engine's answer too (links-fixture.json) ---------- */
{
  const fx = JSON.parse(readFileSync(path.join(repoRoot, "verify-harness/links-fixture.json"), "utf8"));
  for (const c of fx.key) assert.equal(linkKey(c.href), c.key, `linkKey ${JSON.stringify(c.href)}`);
  assert.ok(fx.target.some((c) => c.drive), "the cases of a Drive link were not read");
  for (const c of fx.target) assert.deepEqual(keyTarget(c.key, c.from), c.drive ? { drive: c.drive } : c.path, `keyTarget ${c.key} from ${c.from}`);
  for (const c of fx.written) {
    const links = linksIn(c.md);
    assert.deepEqual(
      links.map((l) => l.href),
      c.hrefs,
      `linksIn: ${c.about}`,
    );
    assert.deepEqual(
      links.map((l) => l.words),
      c.words,
      `linksIn, the words: ${c.about}`,
    );
    const marked = links.flatMap((l, i) => (l.at ? [{ at: l.at.label, text: `L${i}` }, { at: l.at.dest, text: `D${i}` }] : []));
    assert.equal(replaced(c.md, marked), c.placed, `linksIn, where each is: ${c.about}`);
  }
  assert.ok(fx.moved.length >= 30, "the cases of a move were not read");
  for (const c of fx.moved) {
    const places = (when) =>
      indexDocuments(
        c.docs.map((d) => (when === "after" && d.to ? { ...d.to, fileId: d.fileId } : { path: d.path, section: d.section, fileId: d.fileId })),
      );
    const here = { path: c.note.path, section: c.note.section };
    const got = afterMove(
      { before: here, after: c.note.to ?? here },
      { text: c.md, records: c.records, said: c.said ?? [] },
      { before: places("before"), after: places("after") },
    );
    assert.deepEqual(got, c.to === null ? null : { text: c.to.text, records: c.to.records }, `afterMove: ${c.about}`);
  }
  for (const c of fx.relativePath) {
    assert.equal(relativePath(c.from, c.to), c.path, `relativePath ${c.from} → ${c.to}`);
    assert.equal(keyTarget(c.path, c.from), c.to, `and back: ${c.path} from ${c.from}`);
    assert.equal(hrefOf(c.path), c.href, `the destination written for ${c.path}`);
    assert.equal(linkKey(c.href), c.path, `and read back: ${c.href}`);
  }
  const index = indexDocuments(fx.documents);
  for (const c of fx.resolve) {
    const r = resolveLink(c.href, c.note, c.records, index);
    assert.equal(r?.by ?? null, c.by, `resolve, by: ${c.about}`);
    assert.equal(r?.doc?.path ?? null, c.opens, `resolve, opens: ${c.about}`);
    assert.equal(r ? shownWords(c.words, r) : c.words, c.shown, `resolve, shown: ${c.about}`);
  }
  // A comment's words.
  for (const c of fx.inWords) assert.deepEqual(linksInWords(c.text), c.links, `links in words: ${c.about}`);
  for (const c of fx.wordsLink) {
    assert.equal(wordsLink(c.from, c.doc), c.link, `the link written for ${c.doc.path}`);
    assert.deepEqual(wordsRecord(c.from, c.doc), c.record, `the record filed for ${c.doc.path}`);
  }
  for (const c of fx.sidecar) {
    assert.deepEqual(linksForSidecar(c.note, c.bodies, c.records, c.from, c.known ? index : null), c.out, `a sidecar's links: ${c.about}`);
  }
  // The `@` list's documents.
  for (const c of fx.offered) assert.deepEqual(documentsFor(c.query, c.note, index, c.recent).map((d) => d.path), c.paths, `documents offered: ${c.about}`);
  assert.ok(fx.whoCanOpen.some((c) => c.share?.library) && fx.pickNotice.some((c) => c.share?.library), "the cases that name a private library were not read");
  for (const c of fx.whoCanOpen) {
    assert.equal(whoCanOpen(c.doc, c.workspace, c.share ?? null), c.said, `who can open ${c.doc.path}${c.share ? `, in ${c.share.name}` : ""}`);
  }
  for (const c of fx.pickNotice) {
    assert.equal(pickNotice(c.doc, c.from, c.share ?? null), c.notice, `picking ${c.doc.path} from ${c.from}${c.share ? `, in ${c.share.name}` : ""}`);
  }
  for (const c of fx.folderWithin) assert.equal(folderWithin(c.path, c.inSection), c.folder, `the folder of ${c.path}${c.inSection ? ", in a section" : ""}`);
}

/* ---------- Links in a comment's words ---------- */
{
  // What is written for a pick is read back as it was meant: the whole of
  // it one link, its words the document's name, its destination the key the
  // record is filed under, and the path it leads to the document's.
  const from = "Shared with me/Board/talk.md";
  for (const name of ["plan", "my plan", "a [draft] (2)", "back\\slash", "we\\_ird <1>", "naïve 😀", "a)b(c", "]x[", "tab\there", "100%", "a#b", "what?", "%23 #5 %"]) {
    for (const folder of ["Shared with me/Board", "Library/Deep (old)/Down", "My files"]) {
      const doc = { path: `${folder}/${name}.md`, fileId: "f-1", section: null };
      const link = wordsLink(from, doc);
      const read = linksInWords(`see ${link} now`);
      assert.deepEqual(read.map((l) => [l.at, l.end, l.words]), [[4, 4 + link.length, name]], `read back whole: ${link}`);
      assert.equal(linkKey(read[0].href), wordsRecord(from, doc).id, `its key: ${link}`);
      assert.equal(keyTarget(linkKey(read[0].href), from), doc.path, `its document: ${link}`);
    }
  }
  assert.deepEqual(linksInWords("no links here, [just] (brackets) and a ](stray)"), []);
  assert.deepEqual(linksInWords(""), []);
  // A sidecar's records are the same whatever order the comments say them in.
  const index = indexDocuments([
    { path: "Library/a.md", fileId: "f-a", section: null },
    { path: "Library/b.md", fileId: "f-b", section: null },
  ]);
  const note = { path: "Library/n.md", section: null };
  assert.deepEqual(
    linksForSidecar([], ["[b](b.md)", "[a](a.md)"], [], note, index),
    linksForSidecar([], ["[a](a.md) [b](b.md)"], [], note, index),
  );
  // A record picked in a box and not yet said by any comment goes with the
  // next write of the text, and stays through a write that is not of it.
  const picked = [{ id: "a.md", file: "f-a" }];
  assert.deepEqual(linksForSidecar([], [], picked, note, index), []);
  assert.deepEqual(linksForSidecar(null, [], picked, note, index), picked);
}

/* ---------- What a comment shows (words-fixture.json; the iPhone's port answers it too) ---------- */
{
  const fx = JSON.parse(readFileSync(path.join(repoRoot, "verify-harness/words-fixture.json"), "utf8"));
  const index = indexDocuments(fx.documents);
  for (const c of fx.cases) {
    const people = c.people ? { records: fx.personRecords, list: fx.people } : null;
    const links = c.links ? { from: fx.from, records: fx.linkRecords, docs: c.known ? index : null } : null;
    const parts = wordsParts(c.text, people, links).map((part) =>
      "link" in part ? { link: part.link, words: part.words, opens: part.doc?.path ?? null, closed: part.closed, follow: linkToFollow(fx.from, part) } : part,
    );
    assert.deepEqual(parts, c.parts, `a comment's words: ${c.about}`);
  }
  // What is followed is read back as the document's path, whatever its name holds.
  for (const name of ["a b", "100%25", "a#b", "ä?ö", "x+y&z"]) {
    const doc = { path: `Library/Odd/${name}.md`, fileId: "f-1", section: null };
    const follow = linkToFollow("Library/Roadmap/q1.md", { link: "x.md", words: "x", doc, closed: false });
    assert.equal(linkTargetPath(follow, "/w/Library/Roadmap/q1.md"), `/w/${doc.path}`, `followed: ${name}`);
  }
}

/* ---------- linkKey: the destination a record is filed under ---------- */
{
  assert.equal(linkKey("./a.md"), "a.md", "./ is folded away");
  assert.equal(linkKey("a.md"), "a.md");
  assert.equal(linkKey("sub/../a.md"), "a.md");
  assert.equal(linkKey("../GTM/launch-plan.md#friday"), "../GTM/launch-plan.md", "a fragment is not the document");
  assert.equal(linkKey("my%20notes/a.md"), "my notes/a.md", "decoded");
  assert.equal(linkKey("my notes/a.md"), "my notes/a.md", "as the parser hands over <my notes/a.md>");
  assert.equal(linkKey(" page.MD "), "page.MD");
  assert.equal(linkKey("page.html"), null, "a file that is not Markdown is no document");
  for (const href of [
    "https://example.com/a.md",
    "https://doklin.cc/open#w=x&f=f-1",
    "file:///tmp/a.md",
    "//example.com/a.md",
    "#heading",
    "/Users/me/a.md",
    "picture.png",
    "",
  ]) {
    assert.equal(linkKey(href), null, `not a link to a document: ${JSON.stringify(href)}`);
  }
}

/* ---------- paths between notes ---------- */
{
  const q1 = "Library/Roadmap/q1.md";
  assert.equal(keyTarget("../../Shared with me/Board/board-plan.md", q1), "Shared with me/Board/board-plan.md");
  assert.equal(keyTarget("plan.md", q1), "Library/Roadmap/plan.md");
  assert.equal(keyTarget("../../../out.md", q1), null, "out of the workspace");
  assert.equal(relativePath(q1, "Shared with me/Board/board-plan.md"), "../../Shared with me/Board/board-plan.md");
  assert.equal(relativePath(q1, "Library/Roadmap/plan.md"), "plan.md");
  assert.equal(relativePath(q1, "Library/Roadmap/old/plan.md"), "old/plan.md");
  assert.equal(relativePath(q1, "Library/GTM/launch-plan.md"), "../GTM/launch-plan.md");
  assert.equal(relativePath("Library/q1.md", "Library/Roadmap/x.md"), "Roadmap/x.md");
  for (const [from, to] of [
    [q1, "My files/todo.md"],
    ["My files/a/b/c.md", "Library/x.md"],
    ["Library/Roadmap/q1.md", "Library/Roadmap/q1.md"],
  ]) {
    assert.equal(keyTarget(relativePath(from, to), from), to, `there and back: ${from} → ${to}`);
  }
  assert.equal(markdownDestination("../GTM/launch-plan.md"), "../GTM/launch-plan.md");
  assert.equal(markdownDestination("../My notes/a.md"), "<../My notes/a.md>");
  assert.equal(markdownDestination("a (draft).md"), "<a (draft).md>");
  // A name with a #, a ? or a %: those are encoded, and only those.
  assert.equal(hrefOf("../Briefs/Brief #5?.md"), "../Briefs/Brief %235%3F.md");
  assert.equal(hrefOf("100%.md"), "100%25.md");
  assert.equal(hrefOf("naïve 😀 (a)&b+c.md"), "naïve 😀 (a)&b+c.md");
  assert.equal(markdownDestination(hrefOf("Brief #5.md")), "<Brief %235.md>");
  assert.equal(documentName("Library/GTM/launch-plan.md"), "launch-plan");
  assert.equal(documentName("Notes/page.markdown"), "page");
  assert.equal(documentName("node.js.md"), "node.js", "a name ending like a file's is the name");
  assert.equal(linkWords("Q1 [draft]"), "Q1 \\[draft\\]");
}

/* ---------- resolving: the record's id decides, else the path ---------- */
const docs = indexDocuments([
  { path: "Library/GTM/launch-plan-v2.md", fileId: "f-launch", section: null },
  { path: "Library/Roadmap/plan.md", fileId: "f-plan", section: null },
  { path: "Library/Roadmap/new.md", fileId: null, section: null },
  { path: "My files/todo.md", fileId: "f-todo", section: "p-me" },
  { path: "Shared with me/Board/board-plan.md", fileId: "f-board", section: "s-board" },
  // Half moved: one id in two sections. The shared section's is the one.
  { path: "Shared with me/Board/moving.md", fileId: "f-moving", section: "s-board" },
  { path: "Library/moving.md", fileId: "f-moving", section: null },
]);
const NOTE_IN = "Library/Roadmap/q1.md";
{
  assert.equal(docs.byId.get("f-moving").path, "Library/moving.md");
  const records = [
    { id: "../GTM/launch-plan.md", file: "f-launch" },
    { id: "plan.md", file: "f-gone" },
  ];
  const renamed = resolveLink("../GTM/launch-plan.md", NOTE_IN, records, docs);
  assert.deepEqual([renamed.by, renamed.doc.path], ["record", "Library/GTM/launch-plan-v2.md"], "renamed: found by its id");
  const gone = resolveLink("./plan.md", NOTE_IN, records, docs);
  assert.deepEqual([gone.by, gone.doc], ["record", null], "a record whose file is gone opens nothing, never the file now at its path");
  const plain = resolveLink("new.md", NOTE_IN, records, docs);
  assert.deepEqual([plain.by, plain.path, plain.doc.path], ["path", "Library/Roadmap/new.md", "Library/Roadmap/new.md"]);
  const nowhere = resolveLink("missing.md", NOTE_IN, records, docs);
  assert.deepEqual([nowhere.by, nowhere.doc], ["path", null]);
  assert.equal(resolveLink("https://example.com", NOTE_IN, records, docs), null);

  assert.equal(shownWords("launch-plan", renamed), "launch-plan-v2", "a named link shows the name now");
  assert.equal(shownWords("the plan", renamed), "the plan", "the author's words stay");
  assert.equal(shownWords("plan", gone), "plan", "opens nothing: its words as saved");
}

/* ---------- what a save writes ---------- */
{
  const library = { path: NOTE_IN, section: null };
  const save = (note, links, records = []) => linksToSave(note, links, records, docs);

  // 1. Made in this editor: a record from the id, written from where it is.
  {
    const r = save(library, [{ href: "Shared with me/Board/board-plan.md", words: "board-plan", made: "f-board" }]);
    assert.deepEqual(r.links, [{ href: "../../Shared with me/Board/board-plan.md", words: "board-plan" }]);
    assert.deepEqual(r.records, [{ id: "../../Shared with me/Board/board-plan.md", file: "f-board" }]);
    const pasted = save(library, [{ href: "../x/launch-plan.md#friday", words: "see this", made: "f-launch" }]);
    assert.deepEqual(pasted.links, [{ href: "../GTM/launch-plan-v2.md#friday", words: "see this" }], "a pasted link, made from this note, its fragment kept");
  }
  // 2. A record: kept, and written from where its document is now.
  {
    const r = save(library, [{ href: "../GTM/launch-plan.md", words: "launch-plan" }], [{ id: "../GTM/launch-plan.md", file: "f-launch" }]);
    assert.deepEqual(r.links, [{ href: "../GTM/launch-plan-v2.md", words: "launch-plan-v2" }]);
    assert.deepEqual(r.records, [{ id: "../GTM/launch-plan-v2.md", file: "f-launch" }]);
    const same = save(library, [{ href: "./plan.md", words: "Plan" }], [{ id: "plan.md", file: "f-plan" }]);
    assert.deepEqual(same.links, [{ href: "./plan.md", words: "Plan" }], "nothing moved: written as it was");
    const gone = save(library, [{ href: "plan.md", words: "plan" }], [{ id: "plan.md", file: "f-gone" }]);
    assert.deepEqual([gone.links, gone.records], [[{ href: "plan.md", words: "plan" }], [{ id: "plan.md", file: "f-gone" }]], "a file it can't find: as it was, record kept");
  }
  // 3. No record: one by its path, only into the note's own section or Library.
  {
    const r = save(library, [
      { href: "plan.md", words: "plan" },
      { href: "new.md", words: "new" },
      { href: "../../My files/todo.md", words: "todo" },
      { href: "../../Shared with me/Board/board-plan.md", words: "board" },
      { href: "https://example.com", words: "web" },
    ]);
    assert.deepEqual(r.records, [{ id: "plan.md", file: "f-plan" }], "Library only; none for a file with no id yet");
    assert.deepEqual(r.links.map((l) => l.href), ["plan.md", "new.md", "../../My files/todo.md", "../../Shared with me/Board/board-plan.md", "https://example.com"]);
    const inBoard = save({ path: "Shared with me/Board/notes.md", section: "s-board" }, [
      { href: "board-plan.md", words: "board-plan" },
      { href: "../../Library/Roadmap/plan.md", words: "plan" },
      { href: "../../My files/todo.md", words: "todo" },
    ]);
    assert.deepEqual(inBoard.records, [{ id: "board-plan.md", file: "f-board" }, { id: "../../Library/Roadmap/plan.md", file: "f-plan" }], "its own section, and Library");
  }
  // 4. Writing back never reveals: a target in another section stays as written.
  {
    const r = save(library, [{ href: "../Old/board-plan.md", words: "board-plan" }], [{ id: "../Old/board-plan.md", file: "f-board" }]);
    assert.deepEqual(r.links, [{ href: "../Old/board-plan.md", words: "board-plan" }], "moved into something shared: not written back");
    assert.deepEqual(r.records, [{ id: "../Old/board-plan.md", file: "f-board" }]);
    const own = save({ path: "Shared with me/Board/notes.md", section: "s-board" }, [{ href: "old.md", words: "old" }], [{ id: "old.md", file: "f-board" }]);
    assert.deepEqual(own.links, [{ href: "board-plan.md", words: "board-plan" }], "its own section: written from where it is");
  }
  // One record per destination; a record no link uses is gone.
  {
    const r = save(library, [{ href: "plan.md", words: "a" }, { href: "./plan.md", words: "b" }], [{ id: "unused.md", file: "f-todo" }]);
    assert.deepEqual(r.records, [{ id: "plan.md", file: "f-plan" }]);
  }
}

/* ---------- How a link with a record reads ---------- */
{
  const doc = { path: "Library/GTM/launch-final.md", fileId: "f-launch", section: null };
  const from = "Library/Roadmap/q1.md";
  assert.deepEqual(shownLink(from, { href: "../GTM/launch-plan.md", words: "launch-plan" }, doc), {
    href: "../GTM/launch-final.md",
    words: "launch-final",
  }, "a named link takes the name the file has now");
  assert.deepEqual(shownLink(from, { href: "../GTM/launch-plan.md#risks", words: "the plan" }, doc), {
    href: "../GTM/launch-final.md#risks",
    words: "the plan",
  }, "other words are the author's; the #… stays");
  assert.deepEqual(shownLink(from, { href: "./../GTM/launch-final.md", words: "x" }, doc), {
    href: "./../GTM/launch-final.md",
    words: "x",
  }, "a destination that already leads there is kept as written");
  const brief = { path: "Library/GTM/Brief #5?.md", fileId: "f-launch", section: null };
  assert.deepEqual(shownLink(from, { href: "../GTM/launch-plan.md#risks", words: "launch-plan" }, brief), {
    href: "../GTM/Brief %235%3F.md#risks",
    words: "Brief #5?",
  }, "a # and a ? in its name now are percent-encoded, and the #… after them stays");
  assert.deepEqual(shownLink(from, { href: "../GTM/Brief%20%235%3f.md", words: "x" }, brief), {
    href: "../GTM/Brief%20%235%3f.md",
    words: "x",
  }, "and one encoded another way that leads there is kept as written");
}

/* ---------- The editor's records line ---------- */
{
  const records = [{ id: "../GTM/a-->b.md", file: "f-a" }, { id: "plan.md", file: "f-plan" }];
  const line = recordsLine(records, []);
  assert.ok(!line.slice(4, -3).includes("-->"), "nothing in it ends the comment early");
  const editor = `# Note\n\nSee [a](plan.md).\n\n${line}\n`;
  assert.deepEqual(splitLinkRecords(editor), { md: "# Note\n\nSee [a](plan.md).\n", records, people: [] });
  assert.equal(recordsLine([], []), "", "no records, no line");
  assert.deepEqual(splitLinkRecords("# Note\n"), { md: "# Note\n", records: [], people: [] });
  const typed = "# Note\n\n<!--doklin-records {\"links\":[[\"a.md\",\"f-x\"]],\"people\":[]}-->\n";
  assert.deepEqual(splitLinkRecords(typed), { md: typed, records: [], people: [] }, "a comment a person wrote is theirs");
}

/* ---------- Sections ---------- */
{
  // Something shared is a section wherever it sits: Board, a folder shared
  // with this person; Finance, a folder they shared from inside My files.
  const docs = indexDocuments([
    { path: "Library/plan.md", fileId: "f-plan", section: null },
    { path: "Shared with me/Board/board-plan.md", fileId: "f-board", section: "s-board" },
    { path: "My files/todo.md", fileId: "f-todo", section: "p-me" },
    { path: "My files/Work/Finance/q1.md", fileId: "f-q1", section: "s-finance" },
  ]);
  assert.equal(sectionOf("Shared with me/Board/board-plan.md", docs), "s-board");
  assert.equal(sectionOf("Shared with me/Board/new.md", docs), "s-board", "a note not listed yet: its folder's section");
  assert.equal(sectionOf("My files/new.md", docs), "p-me");
  assert.equal(sectionOf("My files/Work/new.md", docs), "p-me", "the nearest listed document above it, not below");
  assert.equal(sectionOf("My files/Work/Finance/2026/new.md", docs), "s-finance", "inside what is shared, however deep");
  assert.equal(sectionOf("Library/new.md", docs), null);
  assert.equal(sectionOf("notes/x.md", docs), null, "a folder that doesn't sync");
  assert.equal(sectionName("Shared with me/Board/x/y.md"), "Board");
  assert.equal(sectionName("Shared with me/Plan.md"), "Plan", "a document shared on its own");
  assert.equal(sectionName("My files/Work/Finance/q1.md"), "My files");
  assert.equal(sectionName("Library/y.md"), "Library");
  const board = docs.byId.get("f-board");
  const todo = docs.byId.get("f-todo");
  const plan = docs.byId.get("f-plan");
  assert.equal(whoCanOpen(board, "Acme", { name: "Board", alone: false }), "Only the people “Board” is shared with can open it.");
  assert.equal(whoCanOpen(board, "Acme", { name: "Board", alone: true }), "Only you can open it, on any device of yours.", "shared with nobody yet");
  assert.equal(whoCanOpen(board, "Acme", null), "Only the people it is shared with can open it.", "an app that cannot name it");
  assert.equal(
    whoCanOpen(board, "Acme", { name: "Founders", alone: false, library: true }),
    "Only the people in “Founders” can open it.",
    "a private library has people in it",
  );
  assert.equal(
    whoCanOpen(board, "Acme", { name: "Founders", alone: true, library: true }),
    "Only you can open it, on any device of yours.",
    "a private library nobody else is in yet",
  );
  assert.equal(whoCanOpen(todo, "Acme", null), "Only you can open it, on any device of yours.");
  assert.equal(whoCanOpen(plan, "Acme", null), "Everyone in Acme can open it.");
  assert.equal(
    pickNotice(board, null),
    "Everyone who can read this note can see “board-plan”, but only the people it is shared with can open it.",
  );
  assert.equal(pickNotice(todo, null), "Everyone who can read this note can see “todo”, but only you can open it.");
  assert.equal(
    pickNotice(board, null, { name: "Founders", alone: false, library: true }),
    "Everyone who can read this note can see “board-plan”, but only the people in “Founders” can open it.",
    "a note in a private library, linked from Library",
  );
  assert.equal(sectionName("Founders/Deals/terms.md"), "Founders", "a private library goes by its folder");
  // A document's folder is said below its section's: the three fixed
  // folders by their names, a private library's when it is said to be one.
  // The cases are the iPhone's too (links-fixture.json, `folderWithin`).
  assert.equal(pickNotice(plan, "s-board"), null, "Library opens for everyone");
  assert.equal(pickNotice(board, "s-board"), null, "its own section");
  assert.equal(pickNotice(board, "p-me"), null, "nobody else reads a note in My files");
}

/* ---------- The list `@` opens ---------- */
{
  const docs = indexDocuments(
    [
      "Library/Roadmap/q1.md",
      "Library/Roadmap/q2.md",
      "Library/GTM/launch-plan.md",
      "Library/GTM/plan-b.md",
      "Library/Plans/budget.md",
      "Library/Ops/the plan for ops.md",
      "Library/Ops/explanation.md",
    ].map((path, i) => ({ path, fileId: `f-${i}`, section: null })),
  );
  const names = (q, recent = []) => documentsFor(q, "Library/Roadmap/q1.md", docs, recent).map((d) => documentName(d.path));
  assert.deepEqual(
    names("plan"),
    ["plan-b", "launch-plan", "the plan for ops", "explanation", "budget"],
    "starts with it, a word starts with it, holds it, its folder holds it",
  );
  assert.deepEqual(names("PLAN", ["Library/Ops/the plan for ops.md"]).slice(0, 3), ["plan-b", "the plan for ops", "launch-plan"], "what changed lately first within each");
  assert.deepEqual(names("").slice(0, 1), ["q2"], "with nothing typed, the note's own folder first, never the note itself");
  assert.deepEqual(names("", ["Library/Plans/budget.md"])[1], "budget", "then what changed lately");
  assert.deepEqual(names("zzz"), []);
}

/* ---------- a Copy link ---------- */
{
  const shared = { domain: "notes.example.com", workspace: "w-0a1b2c3d4e5f", space: "", file: "f-9c8b7a6d5e4f" };
  const deal = { ...shared, space: "s-1a2b3c4d" };
  assert.equal(pageLinkUrl(shared), "https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&f=f-9c8b7a6d5e4f", "no s for the shared workspace");
  assert.equal(pageLinkUrl(deal), "https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&s=s-1a2b3c4d&f=f-9c8b7a6d5e4f");
  for (const link of [shared, deal]) assert.deepEqual(pageLinkOf(pageLinkUrl(link)), link, "it reads back what it wrote");
  assert.deepEqual(pageLinkOf("https://doklin.cc/open/#d=Notes.Example.com&w=w-1&f=f-2"), { domain: "notes.example.com", workspace: "w-1", space: "", file: "f-2" }, "a trailing slash, a domain in any case");
  assert.deepEqual(pageLinkOf("https://doklin.cc/open#d=127.0.0.1%3A8787&w=w-1&f=f-2").domain, "127.0.0.1:8787");
  assert.deepEqual(pageLinkOf("https://doklin.cc/open#d=notes.example.com&w=w-1"), { domain: "notes.example.com", workspace: "w-1", space: "", file: "" }, "cut short: the ids it has");
  for (const not of ["https://doklin.cc/open", "https://doklin.cc/open#w=w-1&f=f-2", "https://doklin.cc/other#d=x&w=w-1&f=f-2", "https://doklin.cc:8443/open#d=x&w=w-1&f=f-2", "https://example.com/open#d=x&w=w-1&f=f-2", "ftp://doklin.cc/open#d=x", "../plan.md", "not a url"]) {
    assert.equal(pageLinkOf(not), null, not);
  }
  // A Drive file's link: the same link with a `d-` id, and `v` pinning a version.
  const logo = { ...deal, file: "d-0a1b2c3d4e5f", version: 5 };
  assert.equal(pageLinkUrl(logo), "https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&s=s-1a2b3c4d&f=d-0a1b2c3d4e5f&v=5");
  assert.deepEqual(pageLinkOf(pageLinkUrl(logo)), logo, "it reads back what it wrote, its version too");
  assert.deepEqual(pageLinkOf(`${pageLinkUrl(deal)}&v=0`), deal, "a v that is no version's number pins none");
}

console.log("PASS doclinks.test.mjs");
