// Drives what a copy holds (src/clipboard.ts) against the real Editor: the
// text for an app that takes text alone, the formatted version for one that
// shows formatting, and the app's own for a paste into a note. A selection
// inside one block is its words; one that spans blocks is markdown and real
// tags; *Copy as Markdown* is the source for every app. Then the same
// through the browser's own clipboard, pasted where another app would take
// it (Chromium only: the others give a page no clipboard to read), and in
// the iPhone's editor (src/ios-editor/), which runs the same code.
// Needs the repo-root vite dev server (port 1420, or PORT). ENGINE=webkit
// runs it in the engine the apps have; the default is Chromium.
import { chromium, webkit } from "playwright";
import { existsSync } from "node:fs";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? " — " + detail : ""}`);
};
const same = (name, got, want) => step(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const WEBKIT = process.env.ENGINE === "webkit";
const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROMIUM ?? (existsSync(RUNNER_CHROMIUM) ? RUNNER_CHROMIUM : undefined);
const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
const ORIGIN = `http://localhost:${process.env.PORT ?? 1420}`;
const context = await browser.newContext({ viewport: { width: 1180, height: 940 } });
if (!WEBKIT) await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
const watched = async () => {
  const opened = await context.newPage();
  opened.on("pageerror", (e) => {
    console.log("PAGEERROR:", e.message);
    step("no page error", false, e.message);
  });
  return opened;
};
let page = await watched();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const EDITOR = ".milkdown .ProseMirror";
const NOTE = "application/x-doklin-note";

async function open(doc, query = "") {
  await page.goto("about:blank");
  await page.goto(`${ORIGIN}/verify-harness/copy.html${query}#${encodeURIComponent(doc)}`);
  await page.waitForSelector(EDITOR, { timeout: 20000 });
  await sleep(400);
}
// The editor reports its text a moment after the last change.
const md = async () => {
  await sleep(450);
  return page.evaluate(() => window.__md);
};
// A selection from the first `a` in the note to the end of the first `b`
// from there on, as a drag across them leaves it.
const select = (a, b = a) =>
  page
    .evaluate(
      ({ editor, a, b }) => {
        const texts = [];
        const walker = document.createTreeWalker(document.querySelector(editor), NodeFilter.SHOW_TEXT);
        for (let n; (n = walker.nextNode()); ) texts.push(n);
        const start = texts.findIndex((n) => n.data.includes(a));
        const end = texts.findIndex((n, i) => i >= start && n.data.includes(b));
        if (start < 0 || end < 0) throw new Error(`not in the note: ${start < 0 ? a : b}`);
        const range = document.createRange();
        range.setStart(texts[start], texts[start].data.indexOf(a));
        range.setEnd(texts[end], texts[end].data.indexOf(b) + b.length);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.querySelector(editor).focus();
      },
      { editor: EDITOR, a, b },
    )
    .then(() => sleep(120));
// A copy or a cut, as the editor answers one: every type it wrote.
const take = (kind = "copy") =>
  page
    .evaluate(
      ({ editor, kind, note }) => {
        const data = new DataTransfer();
        document.querySelector(editor).dispatchEvent(new ClipboardEvent(kind, { clipboardData: data, bubbles: true, cancelable: true }));
        const own = data.getData(note);
        return {
          types: [...data.types].sort(),
          text: data.getData("text/plain"),
          html: data.types.includes("text/html") ? data.getData("text/html").replace('<meta charset="utf-8">', "") : null,
          note: own ? JSON.parse(own).md : null,
        };
      },
      { editor: EDITOR, kind, note: NOTE },
    )
    .then(async (taken) => {
      await sleep(120);
      return taken;
    });
const copyOf = async (a, b = a) => {
  await select(a, b);
  return take();
};
const block = (text) => page.locator(`${EDITOR} :is(h1,h2,h3,p,pre)`).filter({ hasText: text }).first();

const DOC = `# Launch plan

Ship the **new** editor by [Friday](https://example.com/fri), then *rest*. Run \`make\` and see [the notes](notes/plan.md).

## Open questions

- Pricing for teams
- Who owns *support*
  - Nested point

1. First step
2. Second step

- [ ] Call the bank
- [x] Send invoice

> A quoted line

> [!NOTE]
> Remember the **deadline**.

\`\`\`js
const a = 1;
const b = 2;
\`\`\`

| Name | Role |
| --- | ---: |
| Ada | Engineer |

---

Last paragraph.
`;

/* ---------- Inside one block: its words ---------- */

await open(DOC);
let got = await copyOf("Launch");
same("a word of a heading is the word, for every app", [got.text, got.html], ["Launch", null]);
same("and the app's own version is its markdown, exactly", got.note, "# Launch\n");
same("only those are written", got.types, [NOTE, "text/plain"]);

await block("Launch plan").click({ clickCount: 3 });
await sleep(120);
got = await take();
same("a heading clicked three times is its words, with no #", [got.text, got.html], ["Launch plan", null]);

await page.keyboard.press("Home");
await page.keyboard.press("Shift+ArrowDown");
await sleep(120);
got = await take();
same("a heading selected to the start of the next line is its words too", [got.text, got.html], ["Launch plan", null]);

got = await copyOf("new");
same("a bold word is the word as text, and bold where formatting shows", [got.text, got.html], ["new", "<strong>new</strong>"]);

got = await copyOf("the ", "Friday");
same(
  "words with a link in them: no address in the text, the link where formatting shows",
  [got.text, got.html],
  ["the new editor by Friday", 'the <strong>new</strong> editor by <a href="https://example.com/fri">Friday</a>'],
);

got = await copyOf("the notes");
same("a link to another note is its words: it leads nowhere outside this app", [got.text, got.html], ["the notes", null]);
same("and stays a link for a note of this app", got.note, "[the notes](notes/plan.md)\n");

got = await copyOf("Pricing");
same("a word of a list item has no bullet", [got.text, got.html], ["Pricing", null]);
await block("Pricing for teams").click({ clickCount: 3 });
await sleep(120);
got = await take();
same("a whole list item is its words", [got.text, got.html], ["Pricing for teams", null]);
got = await copyOf("Call the bank");
same("a task is its words", [got.text, got.html], ["Call the bank", null]);
got = await copyOf("quoted");
same("a word of a quote has no >", [got.text, got.html], ["quoted", null]);
got = await copyOf("Ada");
same("text in a table's cell is the text", [got.text, got.html], ["Ada", null]);

/* ---------- Across blocks: markdown, and real tags ---------- */

got = await copyOf("Pricing for teams", "support");
step(
  "two list items are a markdown list as text, each with its bullet",
  /^[*-] Pricing for teams\n+[*-] Who owns \*support\*$/.test(got.text),
  JSON.stringify(got.text),
);
same("and a real list where formatting shows", got.html, "<ul><li>Pricing for teams</li><li>Who owns <em>support</em></li></ul>");

got = await copyOf("Who owns ", "Nested point");
same("a list in a list stays one", got.html, "<ul><li>Who owns <em>support</em><ul><li>Nested point</li></ul></li></ul>");

got = await copyOf("First step", "Second step");
same("numbered items keep their numbers", [got.text, got.html], ["1. First step\n2. Second step", "<ol><li>First step</li><li>Second step</li></ol>"]);

got = await copyOf("Call the bank", "Send invoice");
step("tasks keep their boxes as text", /^[*-] \[ \] Call the bank\n+[*-] \[x\] Send invoice$/.test(got.text), JSON.stringify(got.text));
same("and say which are done where formatting shows", got.html, "<ul><li>☐ Call the bank</li><li>☑ Send invoice</li></ul>");

got = await copyOf("Launch plan", "then ");
same(
  "a heading with text under it keeps its # as text",
  got.text,
  "# Launch plan\n\nShip the **new** editor by [Friday](https://example.com/fri), then ",
);
same(
  "and is a heading and a paragraph where formatting shows",
  got.html,
  '<h1>Launch plan</h1><p>Ship the <strong>new</strong> editor by <a href="https://example.com/fri">Friday</a>, then </p>',
);

await page.locator(EDITOR).click();
await page.keyboard.press(`${MOD}+a`);
await sleep(120);
got = await take();
step("the whole note is its markdown, and does not end with a line break", got.text.startsWith("# Launch plan\n\nShip") && got.text.endsWith("Last paragraph."), JSON.stringify(got.text.slice(-40)));
for (const [what, tag] of [
  ["a quote", "<blockquote><p>A quoted line</p></blockquote>"],
  ["a callout, as a quote with its name", "<blockquote><p><strong>Note</strong></p><p>Remember the <strong>deadline</strong>.</p></blockquote>"],
  ["a block of code, with its language", '<pre><code class="language-js">const a = 1;\nconst b = 2;</code></pre>'],
  ["a table", '<table><tbody><tr><th>Name</th><th style="text-align: right">Role</th></tr><tr><td>Ada</td><td style="text-align: right">Engineer</td></tr></tbody></table>'],
  ["a rule", "<hr>"],
  ["a link to another note, as its words", "and see the notes.</p>"],
]) {
  step(`where formatting shows, the whole note has ${what}`, got.html.includes(tag), got.html);
}
step("and nothing of the editor's own is in it", !/ (class="(?!language-)|id=|data-|contenteditable)/.test(got.html), got.html);

/* ---------- Comments stay in the note ---------- */

await open("Before {==the anchor==}{>>#c1 Ada · 2026-07-14T09:12:33Z: a private remark<<} after.\n\nSecond paragraph.\n");
got = await copyOf("Before", "Second");
step(
  "a comment is in no version of a copy",
  ![got.text, got.html, got.note].some((v) => /private remark|c1|\{==|critic/.test(v)) && got.text.startsWith("Before the anchor after."),
  JSON.stringify(got),
);
got = await copyOf("the anchor");
same("nor in the words of the text it is on", [got.text, got.html], ["the anchor", null]);

/* ---------- Cut, and a note that cannot be edited ---------- */

await open(DOC);
await select("Pricing for teams", "support");
got = await take("cut");
step("a cut holds what a copy would", /^[*-] Pricing for teams/.test(got.text) && got.html.startsWith("<ul><li>Pricing"), JSON.stringify(got));
step("and takes it out of the note", !(await md()).includes("Pricing for teams"));

await open(DOC, "?ro=1");
await select("Pricing for teams", "support");
got = await take("cut");
step("read-only: a cut is a copy", /^[*-] Pricing for teams/.test(got.text) && (await md()).includes("Pricing for teams"), JSON.stringify(got.text));

/* ---------- A drag out of the editor ---------- */

await open(DOC);
await select("Launch plan");
const dragged = await page.evaluate((editor) => {
  const box = getSelection().getRangeAt(0).getBoundingClientRect();
  const data = new DataTransfer();
  const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true };
  const dom = document.querySelector(editor);
  dom.dispatchEvent(new DragEvent("dragstart", { ...at, dataTransfer: data }));
  dom.dispatchEvent(new DragEvent("dragend", at));
  return data.getData("text/plain");
}, EDITOR);
same("a drag's text is a copy's: a heading dragged out is its words", dragged, "Launch plan");

/* ---------- Pasted into a note of this app ---------- */

await open(DOC);
await select("new");
await page.evaluate(
  ({ editor }) => {
    window.__copied = new DataTransfer();
    document.querySelector(editor).dispatchEvent(new ClipboardEvent("copy", { clipboardData: window.__copied, bubbles: true, cancelable: true }));
  },
  { editor: EDITOR },
);
await block("Last paragraph.").click();
await page.keyboard.press("End");
await page.evaluate((editor) => {
  document.querySelector(editor).dispatchEvent(new ClipboardEvent("paste", { clipboardData: window.__copied, bubbles: true, cancelable: true }));
}, EDITOR);
step("words copied as plain text are still bold in the note they are pasted into", (await md()).includes("Last paragraph.**new**"), await md());

/* ---------- Copy as Markdown ---------- */

if (!WEBKIT) {
  const clipboard = () =>
    page.evaluate(async () => {
      const out = {};
      for (const item of await navigator.clipboard.read()) for (const type of item.types) out[type] = await (await item.getType(type)).text();
      return out;
    });
  const notices = () => page.evaluate(() => window.__notices.splice(0));
  const AS_MARKDOWN = `${MOD}+Shift+c`;
  await open(DOC);
  await select("Launch");
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  same("Copy as Markdown: a word of a heading keeps its #, and no formatted version is beside it", await clipboard(), { "text/plain": "# Launch" });
  await select("new");
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  same("Copy as Markdown: a bold word keeps its stars", await clipboard(), { "text/plain": "**new**" });
  await select("new");
  await page.keyboard.press(`${MOD}+c`);
  await sleep(200);
  step("and the copy after it is a copy again", (await clipboard())["text/plain"] === "new", JSON.stringify(await clipboard()));

  await select("Pricing for teams", "support");
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  let source = await clipboard();
  step(
    "Copy as Markdown: two list items are their source for every app, with nothing formatted beside it",
    /^[*-] Pricing for teams\n+[*-] Who owns \*support\*$/.test(source["text/plain"]) && !("text/html" in source),
    JSON.stringify(source),
  );
  await block("Last paragraph.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press(`${MOD}+v`);
  step("and pasted into the note it is a list again, not its symbols", /Last paragraph\.\n+[*-] Pricing for teams\n+[*-] Who owns \*support\*/.test(await md()), await md());

  // From a menu: focus is on what was pressed, and the selection is the editor's own.
  await open(DOC);
  await select("Launch plan");
  await page.locator("#menu-copy-as-markdown").click();
  await sleep(200);
  same("Copy as Markdown from a menu copies what was selected in the note", await clipboard(), { "text/plain": "# Launch plan" });
  step(
    "and leaves it selected, in the editor",
    await page.evaluate((editor) => getSelection().toString() === "Launch plan" && document.querySelector(editor).contains(document.activeElement), EDITOR),
  );

  // In a block of code the keys are the code editor's; this one is the window's.
  await page.locator(`${EDITOR} .milkdown-code-block`).scrollIntoViewIfNeeded();
  await page.locator(`${EDITOR} .cm-line`).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  source = await clipboard();
  step("Copy as Markdown: code selected in a block of code is fenced", /^```\w*\nconst a = 1;\n```$/.test(source["text/plain"]) && !("text/html" in source), JSON.stringify(source));
  step("and the caret stays in the code", await page.evaluate(() => document.activeElement?.closest(".cm-editor") != null));

  // Nothing selected: nothing is copied, and the person is told.
  await block("Last paragraph.").click();
  await notices();
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  same("Copy as Markdown with nothing selected says so", await notices(), ["Select the text to copy first."]);
  step("and leaves the clipboard as it was", (await clipboard())["text/plain"] === source["text/plain"], JSON.stringify(await clipboard()));

  // Only the break between two blocks: there is nothing in it to copy.
  await block("Launch plan").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press(`${MOD}+c`);
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  same(
    "a selection of nothing but the break after a heading copies nothing, either way, and Copy as Markdown says so",
    [(await clipboard())["text/plain"], await notices()],
    [source["text/plain"], ["Select the text to copy first."]],
  );

  // A text field keeps the key.
  await page.locator("#text-only").fill("typed here");
  await page.locator("#text-only").selectText();
  await page.keyboard.press(AS_MARKDOWN);
  await sleep(200);
  same("the key pressed in a text field is the field's: nothing is copied and nothing said", [(await clipboard())["text/plain"], await notices()], [source["text/plain"], []]);
  await page.locator("#text-only").fill("");

  // A note that can only be read: the selection is the page's until asked for.
  await open(DOC, "?ro=1");
  const heading = await block("Launch plan").boundingBox();
  await page.mouse.move(heading.x + 2, heading.y + heading.height / 2);
  await page.mouse.down();
  await page.mouse.move(heading.x + heading.width - 2, heading.y + heading.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.locator("#menu-copy-as-markdown").click();
  await sleep(200);
  step("Copy as Markdown from a menu, in a note that can only be read", /^# Launch plan$/.test((await clipboard())["text/plain"]), JSON.stringify(await clipboard()));
  await open(DOC);

  /* ---------- Through the browser's clipboard, as another app reads it ---------- */

  await select("Pricing for teams", "support");
  await page.keyboard.press(`${MOD}+c`);
  await sleep(200);
  let held = await clipboard();
  step(
    "the clipboard holds the text and the formatted version",
    /^[*-] Pricing for teams/.test(held["text/plain"]) && held["text/html"]?.includes("<ul><li>Pricing for teams</li>"),
    JSON.stringify(held),
  );
  await page.locator("#text-only").click();
  await page.keyboard.press(`${MOD}+v`);
  await sleep(200);
  step("a place that takes text alone is given the markdown list", /^[*-] Pricing for teams\n+[*-] Who owns \*support\*$/.test(await page.inputValue("#text-only")), await page.inputValue("#text-only"));
  await page.locator("#formatted").click();
  await page.keyboard.press(`${MOD}+v`);
  await sleep(200);
  same(
    "a place that shows formatting is given a real list, with no symbols",
    await page.$$eval("#formatted li", (items) => items.map((li) => li.textContent)),
    ["Pricing for teams", "Who owns support"],
  );

  await block("Launch plan").click({ clickCount: 3 });
  await page.keyboard.press(`${MOD}+c`);
  await sleep(200);
  held = await clipboard();
  same("a heading copied alone is on the clipboard as its words only", held, { "text/plain": "Launch plan" });
  await page.locator("#text-only").fill("");
  await page.locator("#text-only").click();
  await page.keyboard.press(`${MOD}+v`);
  await sleep(200);
  same("and is pasted as them", await page.inputValue("#text-only"), "Launch plan");

  // A block of code is an editor of its own, and its copy is that editor's.
  await page.locator(`${EDITOR} .milkdown-code-block`).scrollIntoViewIfNeeded();
  await page.locator(`${EDITOR} .cm-line`).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press(`${MOD}+c`);
  await sleep(200);
  same("code selected in a block of code is the code, with no fence", (await clipboard())["text/plain"], "const a = 1;");

  // Back in the note as a person comes back, by a click: the editor puts
  // the selection it had back when it is focused, over one set by script.
  await block("Ship the").click();
  await select("new");
  await page.keyboard.press(`${MOD}+c`);
  await block("Last paragraph.").click();
  await page.keyboard.press("End");
  await page.keyboard.press(`${MOD}+v`);
  step("a real copy and paste inside the note keeps the bold", (await md()).includes("Last paragraph.**new**"), await md());
}

/* ---------- The iPhone's editor ---------- */

await page.close();
page = await watched();
await page.setViewportSize({ width: 390, height: 844 });
await page.addInitScript(() => {
  window.doklinMessages = [];
});
await page.goto(`${ORIGIN}/src/ios-editor/index.html`);
await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"));
await page.evaluate(() =>
  window.doklin.load({
    markdown: "# Launch plan\n\n- Pricing for teams\n- Who owns *support*\n\nLast paragraph.\n",
    base: null,
    meta: null,
    note: "Library/phone.md",
    name: "phone",
    documents: [],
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
);
await page.waitForSelector(`${EDITOR} li`, { timeout: 20000 });
await sleep(300);
got = await copyOf("Launch plan");
same("iPhone: a heading is its words", [got.text, got.html], ["Launch plan", null]);
got = await copyOf("Pricing for teams", "support");
step(
  "iPhone: two list items are markdown as text and a real list where formatting shows",
  /^[*-] Pricing for teams\n+[*-] Who owns \*support\*$/.test(got.text) && got.html === "<ul><li>Pricing for teams</li><li>Who owns <em>support</em></li></ul>",
  JSON.stringify(got),
);

// The app's selection menu asks the page (NoteEditor.swift), and is told
// whether words are selected for it to offer.
const said = async (kind) => {
  await sleep(150);
  return page.evaluate((kind) => window.doklinMessages.filter((m) => m.kind === kind).pop() ?? null, kind);
};
step("iPhone: the app is told that words are selected", (await said("selection"))?.selected === true, JSON.stringify(await said("selection")));
if (!WEBKIT) {
  await select("Launch");
  await page.evaluate(() => window.doklin.copyAsMarkdown());
  await sleep(200);
  same("iPhone: Copy as Markdown puts the source on the clipboard", await page.evaluate(() => navigator.clipboard.readText()), "# Launch");
}
await page.locator(`${EDITOR} p`).last().click();
step("iPhone: and that none are, with only a caret", (await said("selection"))?.selected === false, JSON.stringify(await said("selection")));
await page.evaluate(() => {
  window.doklinMessages.length = 0;
  return window.doklin.copyAsMarkdown();
});
same(
  "iPhone: Copy as Markdown with nothing selected says so",
  (await said("notice"))?.message,
  "Select the text to copy first.",
);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
