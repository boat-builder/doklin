// Drives the as-written harness (as-written.tsx): the REAL editor writing a
// note back as it was written (src/asWritten.ts). What it proves:
//   - a note opens with nothing rewritten: the editor's first report is the
//     file byte for byte, whoever wrote it (an agent's `-` lists and compact
//     table, this app's old `*` lists and padded table, setext headings,
//     `+` and `1)` lists, lazy quotes, hard breaks, indented code, `~~~`,
//     tasks, blank lines at the top and two between blocks);
//   - an edit rewrites only what was edited: a letter in a paragraph, an
//     item, a nested item, a table cell changes that line and no other; a
//     new item takes its list's marker and tightness; undo gives the file
//     back byte for byte, in a paragraph, a table or a list;
//   - fresh writes keep the note's spelling: a padded table stays padded, a
//     loose `*` list loose, a new list takes the note's first list's
//     marker (`-` in a note with none) however it was started, no
//     `snake\_case`, `2 \* 3`, `AT\&T`;
//   - an edited line keeps only the backslashes the Markdown needs, a
//     price's `$` bare where no formula can take it;
//   - an edited line keeps bold around a link, italic around bold, a
//     strike around a link written once, as read;
//   - Markdown pasted in is written in the note's spelling (the editor
//     reads a paste through the page, so it is never as pasted);
//   - two lists brought together stay two lists;
//   - a link read in where its document is now, and a reference link, are
//     written as a save writes them; the blocks around them as read;
//   - the iPhone's editor (src/ios-editor/), which runs the same code.
// Needs a vite dev server for THIS tree (PORT, default 1420).
//   ENGINE=webkit   run in WebKit (on a Mac)
import { chromium, webkit } from "playwright";
import { existsSync } from "node:fs";

const PORT = process.env.PORT ?? "1420";
const ORIGIN = `http://localhost:${PORT}`;
const WEBKIT = process.env.ENGINE === "webkit";
const MAC = process.platform === "darwin";
const MOD = MAC ? "Meta" : "Control";
const EDITOR = ".ProseMirror";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : " — " + detail}`);
};
const same = (name, got, want) => step(name, got === want, `\n--- got\n${got}\n--- want\n${want}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(fn, timeout = 10000, every = 100) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error("poll timeout: " + last);
}

const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch(existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {});
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
if (!WEBKIT) await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });

let page;
const open = async (note) => {
  if (page) await page.close();
  page = await context.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
  await page.goto(`${ORIGIN}/verify-harness/as-written.html?note=${note}`);
  await poll(() => page.evaluate(() => window.__md.length > 0));
  await sleep(300);
  return page.evaluate(() => window.__in);
};
const md = () => page.evaluate(() => window.__md);
/** The note's markdown once it has changed from `was`. */
const changed = (was) => poll(async () => ((await md()) !== was ? md() : null), 5000);

/** Put the caret at the end of the editor's block whose text starts with
 *  `words` (a paragraph, a heading, a list item's paragraph, a cell). */
async function endOf(words, tag = "p, h1, h2, h3, td, th") {
  const block = page.locator(`${EDITOR} :is(${tag})`).filter({ hasText: words }).first();
  await block.scrollIntoViewIfNeeded();
  await block.click();
  await page.keyboard.press(MAC ? "Meta+ArrowRight" : "End");
  await sleep(50);
}

/** Lines of `got` that differ from `want`'s, in order, as `-old` / `+new`. */
function diff(want, got) {
  const a = want.split("\n");
  const b = got.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  return [...a.slice(start, endA + 1).map((l) => `-${l}`), ...b.slice(start, endB + 1).map((l) => `+${l}`)];
}
const diffIs = (name, want, got, lines) => same(name, diff(want, got).join("\n"), lines.join("\n"));

/* ---------- Opening writes the file back as it was ---------- */

for (const note of ["agent", "app", "varied", "moved", "pair", "escapes", "marks", "plain"]) {
  const source = await open(note);
  const got = await md();
  if (note === "varied" || note === "moved" || note === "pair") continue; // below
  same(`${note}: the note opens as written, byte for byte`, got, source);
}

{
  const source = await open("varied");
  // remark would make the setext heading `#`, the `+` and `1)` lists `*` and
  // `1.`, the lazy line `>`, the hard break `\`, the indented code and the
  // `~~~` fence fenced with backticks, the tasks loose, the third list
  // `1. 2. 3.`, `a_b` `a\_b`, and lose the blank lines.
  same("varied: every spelling and blank line is kept", await md(), source);
}

/* ---------- An edit rewrites only what was edited ---------- */

{
  const source = await open("agent");
  await endOf("Intro paragraph");
  await page.keyboard.type(" More");
  const got = await changed(source);
  diffIs("agent: a word typed in a paragraph changes that line alone", source, got, [
    "-Intro paragraph about snake_case names, 2 * 3 maths and AT&T.",
    "+Intro paragraph about snake_case names, 2 * 3 maths and AT&T. More",
  ]);
  step("agent: no backslash where the Markdown needs none", !/\\[_*&]/.test(got), got);

  await page.keyboard.press(`${MOD}+z`);
  await poll(async () => (await md()) === source, 5000).catch(() => {});
  same("agent: undo gives the file back byte for byte", await md(), source);

  await endOf("first item");
  await page.keyboard.type(" too");
  let now = await changed(source);
  diffIs("agent: a word typed in a list item changes that item alone", source, now, ["-- first item", "+- first item too"]);

  await endOf("nested child");
  await page.keyboard.type("!");
  let was = now;
  now = await changed(was);
  diffIs("agent: and in a nested item, that line alone", was, now, ["-  - nested child", "+  - nested child!"]);

  await endOf("third item");
  await page.keyboard.press("Enter");
  await page.keyboard.type("fourth item");
  was = now;
  now = await changed(was);
  diffIs("agent: a new item takes its list's marker, with no blank line", was, now, ["+- fourth item"]);

  await endOf("longer name", "td, th");
  await page.keyboard.type("s");
  was = now;
  now = await changed(was);
  diffIs("agent: a letter in a table cell changes that row alone", was, now, ["-| longer name | 22 |", "+| longer names | 22 |"]);

  await endOf("star list");
  await page.keyboard.type(" here");
  was = now;
  now = await changed(was);
  diffIs("agent: a `*` list stays `*`", was, now, ["-* star list", "+* star list here"]);

  await endOf("Final words");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- new list");
  was = now;
  now = await changed(was);
  same("agent: a new list takes the note's first list's marker", now, `${was.trimEnd()}\n\n- new list\n`);
}

{
  const source = await open("agent");
  for (const [words, tag, what] of [
    ["longer name", "td, th", "a table cell"],
    ["second item", "p", "a list item"],
    ["nested child", "p", "a nested item"],
    ["two", "p", "a numbered item"],
  ]) {
    await endOf(words, tag);
    await page.keyboard.type("Z");
    await changed(source);
    await page.keyboard.press(`${MOD}+z`);
    await poll(async () => (await md()) === source, 3000).catch(() => {});
    same(`agent: undo of a letter in ${what} gives the file back byte for byte`, await md(), source);
  }
}

{
  const source = await open("app");
  await endOf("two");
  await page.keyboard.type("!");
  let now = await changed(source);
  diffIs("app: a loose `*` list stays loose and `*`", source, now, ["-* two", "+* two!"]);

  await endOf("longer name", "td, th");
  await page.keyboard.type("s");
  const was = now;
  now = await changed(was);
  const table = now.split("\n").filter((l) => l.startsWith("|"));
  step(
    "app: a padded table is padded again whole",
    table.length === 4 && table.every((l) => l.length === table[0].length) && table[3].startsWith("| longer names |"),
    now,
  );
  diffIs("app: and nothing else changes", was.replace(/\n\|[^\n]*/g, ""), now.replace(/\n\|[^\n]*/g, ""), []);
}

{
  const source = await open("plain");
  await endOf("No lists here");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- first");
  const now = await changed(source);
  same("plain: a new list in a note with none is a `-` list", now, `${source.trimEnd()}\n\n- first\n`);
}

{
  const source = await open("plain");
  await endOf("No lists here");
  await page.keyboard.press("Enter");
  await page.keyboard.type("* starred");
  const now = await changed(source);
  same("plain: a list started with `* ` takes the note's spelling too", now, `${source.trimEnd()}\n\n- starred\n`);
}

/* ---------- Links and references ---------- */

{
  await open("moved");
  const got = await md();
  same(
    "moved: a link to a moved document is written where it is now, the rest as read",
    got.replace(/\n\n<!--\u{E000}doklin-records [^\n]*\n*$/u, "\n"),
    `# Links

See [the plan](<Plans/plan v2.md>) for more.

- kept *as* read
- second

The end.
`,
  );
}

{
  const source = await open("pair");
  same(
    "pair: a reference link is written whole, the rest as read",
    await md(),
    source.replace("A [reference][r] link.\n\n[r]: https://example.com\n", "A [reference](https://example.com) link.\n"),
  );
  const was = await md();
  await page.locator(`${EDITOR} p`).filter({ hasText: "Between the lists." }).click({ clickCount: 3 });
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await poll(async () => !(await md()).includes("Between"), 5000).catch(() => {});
  same(
    "pair: two lists brought together stay two lists",
    await md(),
    was.replace("- b\n\nBetween the lists.\n\n- c\n- d\n", "- b\n\n* c\n* d\n"),
  );
}

/* ---------- Pasted Markdown is written in the note's spelling ---------- */

{
  const source = await open("plain");
  await endOf("No lists here");
  await page.keyboard.press("Enter");
  await page.evaluate((editor) => {
    const data = new DataTransfer();
    data.setData("text/plain", "* pasted one\n* pasted two\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n");
    document.querySelector(editor).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, EDITOR);
  const now = await changed(source);
  same(
    "plain: a pasted list and table are written in the note's spelling",
    now,
    `${source.trimEnd()}\n\n- pasted one\n- pasted two\n\n| a | b |\n| :--- | ---: |\n| 1 | 2 |\n`,
  );
}

/* ---------- An edited line keeps only the backslashes it needs ---------- */

{
  const source = await open("escapes");
  let was = source;
  const formulas = (words) => page.locator(`${EDITOR} p`).filter({ hasText: words }).locator("[data-type=math_inline]").count();
  step("escapes: no formula is read between two prices", (await formulas("Money:")) === 0);
  step("escapes: a formula is read as one", (await formulas("Maths:")) === 1);
  for (const [words, tag] of [
    ["Plain:", "p"],
    ["Starts", "p"],
    ["Money:", "p"],
    ["Needed:", "p"],
    ["Maths:", "p"],
    ["in an item", "p"],
    ["not a task", "p"],
  ]) {
    await endOf(words, tag);
    await page.keyboard.type("!");
    const now = await changed(was);
    const line = was.split("\n").find((l) => l.includes(words));
    diffIs(`escapes: "${line}" edited keeps its spelling`, was, now, [`-${line}`, `+${line}!`]);
    was = now;
  }
}

/* ---------- A mark over several pieces of text is written once ---------- */

{
  let was = await open("marks");
  for (const words of ["Bold:", "Italic:", "Struck:"]) {
    await endOf(words, "p");
    await page.keyboard.type("!");
    const now = await changed(was);
    const line = was.split("\n").find((l) => l.startsWith(words));
    diffIs(`marks: "${line}" edited keeps its marks whole`, was, now, [`-${line}`, `+${line}!`]);
    was = now;
  }
}

/* ---------- The iPhone's editor ---------- */

await page.close();
page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
await page.setViewportSize({ width: 390, height: 844 });
await page.addInitScript(() => {
  window.doklinMessages = [];
});
await page.goto(`${ORIGIN}/src/ios-editor/index.html`);
await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"));
const agentNote = (await (async () => {
  const p = await context.newPage();
  await p.goto(`${ORIGIN}/verify-harness/as-written.html?note=agent`);
  await poll(() => p.evaluate(() => window.__md.length > 0));
  const text = await p.evaluate(() => window.__in);
  await p.close();
  return text;
})());
await page.evaluate(
  (markdown) =>
    window.doklin.load({
      markdown,
      base: null,
      meta: null,
      note: "Library/agent.md",
      name: "agent",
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
  agentNote,
);
const said = (kind) => page.evaluate((kind) => window.doklinMessages.filter((m) => m.kind === kind).pop() ?? null, kind);
await poll(() => said("loaded"), 20000);
same("iPhone: the note opens as written, byte for byte", (await said("loaded")).markdown, agentNote);
await endOf("Intro paragraph");
await page.keyboard.type(" More");
await poll(async () => (await said("changed"))?.markdown.includes(" More"), 5000);
diffIs("iPhone: a word typed in a paragraph changes that line alone", agentNote, (await said("changed")).markdown, [
  "-Intro paragraph about snake_case names, 2 * 3 maths and AT&T.",
  "+Intro paragraph about snake_case names, 2 * 3 maths and AT&T. More",
]);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
