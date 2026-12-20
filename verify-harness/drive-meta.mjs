// Drives the REAL App over meta.html's IPC stub through the entity-meta
// layout (src/metaFile.ts): expansion of a bare marker and its meta record
// feeding the editor full CriticMarkup, opening writing nothing, a reply
// saving as a meta-only write (markdown byte-identical), reload persistence,
// a comment whose words would be markdown staying a comment,
// orphan surfacing, deletions updating both files, a save that stops
// between its two writes, a comment on words across bold, links and
// code written so that it reads back as one thread, and bold and italic
// after a comment written back as the note has them, by the Mac's editor
// and by the iPhone's page (src/ios-editor/).
import { chromium } from "playwright";

import { existsSync, mkdirSync } from "node:fs";
const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 8000, every = 100) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, every));
  }
  throw new Error("poll timeout: " + last);
}

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto("http://localhost:1420/verify-harness/meta.html");

const fsGet = (p) => page.evaluate((path) => window.__fs.get(path), p);
const persistFs = () =>
  page.evaluate(() =>
    sessionStorage.setItem("harness-fs", JSON.stringify([...window.__fs])),
  );

// 1. Boot: the document opens; the editor shows the thread (expansion
//    happened at the read boundary) with its body in the rail.
await poll(async () => (await page.locator(".ProseMirror").count()) >= 1);
await poll(async () => (await page.locator(".critic-anchor").count()) >= 1);
await poll(async () =>
  (await page.locator(".comment-card").first().textContent()).includes(
    "needs a stronger opening",
  ),
);
step("doc opens: anchor highlighted, body in the rail", true);
await page.screenshot({ path: `${SHOTS}/meta-01-boot.png` });

// 2. Opening writes nothing: the markdown keeps its bare marker, the body
//    stays in the entity meta.
await page.waitForTimeout(600);
const opened = await page.evaluate(() => window.__writes.slice());
const md1 = await fsGet("/docs/notes.md");
step(
  "opening writes nothing: bare marker in md, body in meta",
  opened.length === 0 && md1.includes("{>>#m1meta<<}") && !md1.includes("needs a stronger opening"),
  opened.join(", "),
);

// 4. A reply typed in the rail is a body-only change: the meta gains the
//    entry while the markdown file stays byte-identical (no write at all).
const mdBeforeReply = await fsGet("/docs/notes.md");
await page.locator(".comment-card").first().click();
await page.locator(".comment-reply-composer textarea").click();
await page.keyboard.type("reply from harness");
await page.keyboard.press("Enter");
await poll(async () => {
  const m = await fsGet("/docs/notes.meta.jsonl");
  return m?.includes("reply from harness");
});
const mdAfterReply = await fsGet("/docs/notes.md");
step(
  "reply is a meta-only save — markdown byte-identical",
  mdAfterReply === mdBeforeReply,
);
await page.screenshot({ path: `${SHOTS}/meta-02-reply.png` });

// 4b. A comment may say anything: a web address, an email address, stars,
//     backticks, a link. None of it is markdown to the note's parser.
const HARD = "see https://example.com/a_b or www.example.com, mail bo@example.com, *really* `now` [plan](other.md) <b>!</b>";
await page.locator(".comment-reply-composer textarea").click();
await page.keyboard.type(HARD);
await page.keyboard.press("Enter");
await poll(async () => (await fsGet("/docs/notes.meta.jsonl"))?.includes("mail bo@example.com"));
step("a reply that says a web address, an email, stars and a link is a meta-only save too", (await fsGet("/docs/notes.md")) === mdBeforeReply);

// 5. Relaunch over the same disk: the hybrid layout expands back — thread
//    and reply render from marker + meta records.
await persistFs();
await page.reload();
await poll(async () => (await page.locator(".critic-anchor").count()) >= 1);
await poll(async () =>
  (await page.locator(".comments-rail").textContent()).includes("needs a stronger opening"),
);
// Replies collapse to a "1 reply" hint until the card is active.
await page.locator(".comment-card").first().click();
await poll(async () =>
  (await page.locator(".comments-rail").textContent()).includes("reply from harness"),
);
step("reload expands marker + meta back into the full thread", true);
const hardBodies = await page.locator(".comment-entry-body").allTextContents();
const noteText = await page.locator(".ProseMirror").first().innerText();
await page.waitForTimeout(600);
// The one thing a comment's words are read for besides a mention: a link
// to a document, shown as its words (src/commentWords.ts).
const linkShown = await page.locator(".comment-entry-body a.comment-link").allTextContents();
step(
  "what a comment says is never read as markdown: the thread is whole after a reload, its words as typed, and none of them in the note",
  hardBodies.includes(HARD.replace("[plan](other.md)", "plan")) &&
    JSON.stringify(linkShown) === JSON.stringify(["plan"]) &&
    (await fsGet("/docs/notes.meta.jsonl")).includes(JSON.stringify(HARD).slice(1, -1)) &&
    !noteText.includes("{>>") &&
    !noteText.includes("example.com") &&
    (await fsGet("/docs/notes.md")) === mdBeforeReply,
  JSON.stringify(hardBodies),
);

// 6. A meta record whose marker is gone (external edit elsewhere) surfaces
//    as an orphan card — kept, labeled, never silently dropped. The sidecar
//    also files a link's file (step 7 checks it survives).
const LINK = `{"t":"link","id":"other.md","file":"f-0123456789ab"}`;
await page.evaluate((link) => {
  const p = "/docs/notes.meta.jsonl";
  const line =
    `{"t":"mthread","id":"orphmm1","comments":[{"author":"Ghost","at":1,"body":"orphan body"}]}`;
  window.__fs.set(p, window.__fs.get(p) + link + "\n" + line + "\n");
  sessionStorage.setItem("harness-fs", JSON.stringify([...window.__fs]));
}, LINK);
await page.reload();
const orphanCard = page.locator(".comment-card:has(.comment-orphan-note)");
await poll(async () => (await orphanCard.count()) === 1);
step(
  "marker-less meta record shows as an orphan card",
  (await orphanCard.textContent()).includes("orphan body") &&
    (await orphanCard.textContent()).includes("no longer in the document"),
);
await page.screenshot({ path: `${SHOTS}/meta-03-orphan.png` });

// 7. Deleting the orphan removes its record from the meta.
await orphanCard.click();
await orphanCard.locator('[title="Delete comment"]').click();
await poll(async () => {
  const m = await fsGet("/docs/notes.meta.jsonl");
  return m !== undefined && !m.includes("orphmm1");
});
step("orphan delete scrubs its meta record", true);
step("a link record rides through the app's own sidecar write", (await fsGet("/docs/notes.meta.jsonl")).includes(LINK));

// 8. A save is the sidecar first, then the text, and fails whole. With the
//    markdown's write refused, deleting the thread writes the sidecar and
//    stops: the text on disk still has its marker, and the sidecar still
//    has the record it names (add before, drop after).
await page.evaluate(() => {
  window.__failWrite = "/docs/notes.md";
  window.__writes.length = 0;
});
const realCard = page.locator(".comment-card:not(:has(.comment-orphan-note))");
await realCard.first().click();
await realCard.first().locator('[title="Delete comment"]').first().click();
await poll(async () => (await page.evaluate(() => window.__writes.slice())).includes("/docs/notes.meta.jsonl"));
await page.waitForTimeout(300);
{
  const md = await fsGet("/docs/notes.md");
  const m = await fsGet("/docs/notes.meta.jsonl");
  step(
    "a save stopped after the sidecar leaves the text's records in it",
    md.includes("{>>#m1meta<<}") && m.includes('"id":"m1meta"'),
    m,
  );
}

// 9. The next save, once the disk takes it, updates BOTH files: the marker
//    leaves the markdown, the record leaves the meta.
await page.evaluate(() => {
  window.__failWrite = null;
});
await page.locator(".ProseMirror p").last().click();
await page.keyboard.press("End");
await page.keyboard.type(" Again.");
await poll(async () => {
  const md = await fsGet("/docs/notes.md");
  const m = await fsGet("/docs/notes.meta.jsonl");
  return md !== undefined && !md.includes("{>>#m1meta") && m !== undefined && !m.includes("m1meta");
});
step("thread delete scrubs marker from md and record from meta", true);

// 10. A comment on words across bold, a space, a link, `foo**bar**baz` and
//     code is written as a marker around each run of words and nothing
//     else, so it is one thread again when the note is read, and none of it
//     shows in the note.
const MIXED = "**PR:** [#1409](https://example.com/pull/1409) foo**bar**baz `code` end";
await page.evaluate((mixed) => {
  sessionStorage.setItem(
    "harness-fs",
    JSON.stringify([
      ["/docs/notes.md", `# Notes\n\n${mixed}\n\nA closing paragraph.\n`],
      ["/docs/other.md", `# Other\n`],
    ]),
  );
}, MIXED);
await page.reload();
await poll(async () => (await page.locator(".ProseMirror p").count()) >= 2);
// Select the paragraph's words: from its first text to its last, or only
// the code in it.
const selectIn = (which) =>
  page.evaluate((which) => {
    const p = document.querySelector(".ProseMirror p");
    const texts = [];
    const walk = document.createTreeWalker(which === "code" ? p.querySelector("code") : p, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) texts.push(walk.currentNode);
    const range = document.createRange();
    range.setStart(texts[0], 0);
    range.setEnd(texts[texts.length - 1], texts[texts.length - 1].length);
    p.closest(".ProseMirror").focus();
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, which);
const commentButton = page.locator(".milkdown-toolbar .toolbar-item").last();
await selectIn("code");
await page.mouse.up();
await poll(async () => commentButton.isVisible());
await commentButton.click();
await page.waitForTimeout(300);
step("Comment on code alone starts no thread: a comment is on words", (await page.locator(".comment-card").count()) === 0);
await selectIn("all");
await page.mouse.up();
await poll(async () => commentButton.isVisible());
await commentButton.click();
await poll(async () => (await page.locator(".comment-card.is-active textarea").count()) === 1);
await page.keyboard.type("on words across marks");
await page.keyboard.press("Enter");
await poll(async () => (await fsGet("/docs/notes.meta.jsonl"))?.includes("on words across marks"));
await poll(async () => (await fsGet("/docs/notes.md")).includes("{==end==}"));
{
  const line = (await fsGet("/docs/notes.md")).split("\n")[2];
  const id = /\{>>#([a-z0-9]+)<<\}/.exec(line)?.[1];
  const m = (w) => `{==${w}==}{>>#${id}<<}`;
  const expected = `**${m("PR:")}** [${m("#1409")}](https://example.com/pull/1409) ${m("foo")}**${m("bar")}**${m("baz")} \`code\` ${m("end")}`;
  step("each run of a comment's words is a marker of its own, and nothing else is in one", line === expected, line);
}
await persistFs();
await page.reload();
await poll(async () => (await page.locator(".comment-card").count()) >= 1);
await page.waitForTimeout(400);
{
  const shown = await page.locator(".ProseMirror p").first().innerText();
  const anchors = await page.locator(".ProseMirror p").first().locator(".critic-anchor").allInnerTexts();
  const cards = await page.locator(".comment-card").allTextContents();
  step(
    "read again, it is one thread on those words, and none of it shows in the note",
    shown === "PR: #1409 foobarbaz code end" &&
      JSON.stringify(anchors) === JSON.stringify(["PR:", "#1409", "foo", "bar", "baz", "end"]) &&
      cards.length === 1 &&
      cards[0].includes("on words across marks"),
    `${JSON.stringify(shown)} ${JSON.stringify(anchors)} ${cards.length}`,
  );
}

// 11. Bold and italic after a comment keep their stars and underscores.
//     The parser reads a copy of the note in which what each comment says
//     is shielded, and longer; Milkdown reads each bold's marker from the
//     note at the place the parser gives it. A place left as the copy's
//     pointed past the bold (at a letter, a dot, or past the end), and the
//     first edit wrote that in place of the stars.
const STARRED = ["**42%** finish onboarding today", "__60%__ is the _target_"];
const TOUR = {
  t: "mthread",
  id: "tour1",
  comments: [
    { author: "Studio", at: 1782900000000, body: "Keep it under a minute, and say why the tour matters to someone who is new." },
    { author: "Maya", at: 1782903600000, body: "Agreed: three stops at most." },
  ],
};
const TOUR_NOTE =
  "# Notes\n\nSee [the plan](other.md) before the launch, and {==keep the tour short==}{>>#tour1<<}.\n\n" +
  `- ${STARRED[0]}\n- ${STARRED[1]}\n\n` +
  "A closing paragraph, long enough that a place moved by the comment's length lands inside it, as it did in the note this was found in.\n";
await page.evaluate(
  ([note, tour]) => {
    sessionStorage.setItem(
      "harness-fs",
      JSON.stringify([
        ["/docs/notes.md", note],
        ["/docs/notes.meta.jsonl", `{"doklin":"meta","v":1}\n${JSON.stringify(tour)}\n`],
        ["/docs/other.md", `# Other\n`],
      ]),
    );
  },
  [TOUR_NOTE, TOUR],
);
await page.reload();
await poll(async () => (await page.locator(".ProseMirror li").count()) >= 2);
await poll(async () => (await page.locator(".comment-card").count()) >= 1);
await page.waitForTimeout(600);
step("a note with a comment before bold opens without a write", (await page.evaluate(() => window.__writes.length)) === 0);
await page.locator(".ProseMirror li", { hasText: "finish onboarding" }).click();
await page.keyboard.press("End");
await page.keyboard.type(" Done.");
await poll(async () => (await fsGet("/docs/notes.md")).includes("Done."));
{
  const saved = await fsGet("/docs/notes.md");
  step(
    "the first edit after it, in the list, writes the bold and italic as the note has them",
    STARRED.every((part) => saved.includes(part)) && saved.includes("{==keep the tour short==}{>>#tour1<<}"),
    saved,
  );
}

// The iPhone's page reads and writes the note with the same plugins: what
// it hands back when the note is loaded (the baseline) and after an edit.
const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
phone.on("pageerror", (e) => console.log("PAGEERROR (iPhone):", e.message));
await phone.addInitScript(() => {
  window.doklinMessages = [];
});
await phone.goto("http://localhost:1420/src/ios-editor/index.html");
await phone.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"));
await phone.evaluate(
  ([note, tour]) =>
    window.doklin.load({
      markdown: note,
      base: null,
      meta: `{"doklin":"meta","v":1}\n${JSON.stringify(tour)}\n`,
      note: "Library/notes.md",
      name: "notes",
      documents: [{ path: "Library/other.md", fileId: "f-0123456789ab", section: null }],
      recent: [],
      workspace: "Acme",
      people: null,
      readers: null,
      shares: {},
      block: null,
      prefix: null,
      naming: false,
      tags: [],
      drive: null,
    }),
  [TOUR_NOTE, TOUR],
);
await phone.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "loaded"), null, { timeout: 20000 });
{
  const loaded = await phone.evaluate(() => window.doklinMessages.find((m) => m.kind === "loaded").markdown);
  step("iPhone: the note as the page reads it keeps the bold and italic after a comment", STARRED.every((part) => loaded.includes(part)), loaded);
}
await phone.locator(".ProseMirror li", { hasText: "finish onboarding" }).click();
await phone.keyboard.press("End");
await phone.keyboard.type(" Done.");
await poll(() => phone.evaluate(() => window.doklinMessages.some((m) => m.kind === "changed" && m.markdown.includes("Done."))));
{
  const changed = await phone.evaluate(() => window.doklinMessages.filter((m) => m.kind === "changed").pop().markdown);
  step(
    "iPhone: and an edit in the list writes them as the note has them",
    STARRED.every((part) => changed.includes(part)) && changed.includes("{==keep the tour short==}{>>#tour1<<}"),
    changed,
  );
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length === 0 ? 0 : 1);
