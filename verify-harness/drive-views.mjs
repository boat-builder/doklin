// Custom views in the real editor (views.html): part names in a plain note,
// and the note folded into sections while its view is shown
// (src/viewSections.ts). The Markdown stays byte for byte what it was,
// the keys at a section's edge, undo, comments, find and callouts act as
// in the plain note, and typing in a long note costs what it costs plain.
// A view drawn (src/viewDraw.ts, src/viewEditorCss.ts): its selectors pick
// in the editor what the view's matcher picks in the structure, and tabs,
// toggles and values are drawn and follow the caret, a find and typing.
// Islands are told their block's data and the theme, follow typing, put the
// caret where a click in them says, and cost typing nothing.
//
//   ENGINE=chromium|webkit PORT=1420 node verify-harness/drive-views.mjs
//   PART=edits | PART=draw | PART=time | PART=islands | PART=app   (one part alone)
//
// Needs the harness's vite server (CLAUDE.md). WebKit's run is the one that
// matters for the Mac and the iPhone; Chromium's for the browser.
import { chromium, webkit } from "playwright";

const ENGINE = process.env.ENGINE ?? "chromium";
const PORT = process.env.PORT ?? "1420";
const ORIGIN = process.env.HARNESS_ORIGIN ?? `http://localhost:${PORT}`;
const MOD = process.platform === "darwin" ? "Meta" : "Control";
// End does not move the caret in a Mac's WebKit; Cmd+Right does.
const LINE_END = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
const browser = await (ENGINE === "webkit" ? webkit : chromium).launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

let failed = 0;
const times = [];
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failed++;
}

let loads = 0;
async function load(query = "", note = "") {
  // A page of its own each time: a new hash alone would not load it again.
  const q = `${query || "?"}${query ? "&" : ""}load=${++loads}`;
  await page.goto(`${ORIGIN}/verify-harness/views.html${q}${note ? "#" + encodeURIComponent(note) : ""}`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 30000 });
  await page.waitForTimeout(300);
}
const md = () => page.evaluate(() => window.__md);
const flush = () => page.evaluate(() => window.__handle.current.flushMarkdown());
const setView = async (shown) => {
  await page.evaluate((s) => window.__setView(s), shown);
  await page.waitForTimeout(200);
};
/** The document's shape: containers and parts by name, other blocks by a letter. */
const structure = () =>
  page.evaluate(() => {
    const walk = (n) => {
      const kids = (n.content ?? []).map(walk).join(",");
      if (n.type === "doc") return kids;
      if (["dk_section", "dk_body", "dk_lead", "dk_part"].includes(n.type)) {
        const name = n.attrs?.part || n.attrs?.name;
        return `${n.type}${name ? `(${name})` : ""}[${kids}]`;
      }
      return n.type === "heading" ? `h${n.attrs.level}` : n.type[0];
    };
    return walk(window.__doc());
  });

/** The caret `offset` characters into the first text in the editor that
 *  holds `text` (inside `scope`). */
async function caret(text, offset = text.length, scope = ".ProseMirror") {
  const ok = await page.evaluate(
    ({ text, offset, scope }) => {
      const root = document.querySelector(scope);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.data.indexOf(text);
        if (at < 0) continue;
        document.querySelector(".ProseMirror").focus();
        const range = document.createRange();
        range.setStart(n, at + offset);
        range.collapse(true);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return true;
      }
      return false;
    },
    { text, offset, scope },
  );
  await page.waitForTimeout(60);
  return ok;
}
/** The caret at the end of `text`, wherever it is in the note: a long
 *  table draws its rows only near the screen, so the note scrolls down
 *  until a row holding `text` is drawn. */
async function caretAfterFound(text) {
  for (let step = 0; step < 400; step++) {
    if (await caret(text)) return;
    const moved = await page.evaluate(() => {
      let box = document.querySelector(".ProseMirror");
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      const scroller = box ?? document.scrollingElement;
      const before = scroller.scrollTop;
      scroller.scrollTop += scroller.clientHeight * 0.7;
      return scroller.scrollTop !== before;
    });
    await page.waitForTimeout(50);
    if (!moved && !(await caret(text))) throw new Error(`"${text}" is not in the note`);
  }
  throw new Error(`"${text}" was never drawn`);
}
async function type(keys) {
  await page.keyboard.type(keys, { delay: 5 });
  await page.waitForTimeout(80);
}
async function press(key, times = 1) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
  await page.waitForTimeout(80);
}
/** Undo until the Markdown is `to` again: how many steps it took (12 = never). */
async function undoTo(to) {
  let n = 0;
  for (; n < 12 && (await md()) !== to; n++) {
    await press(`${MOD}+z`);
    await flush();
  }
  return n;
}

const part = (name) => !process.env.PART || process.env.PART === name;

if (part("edits")) {
  /* ---------- Part names in a plain note ---------- */

  await load("?view=0");
  await flush();
  const plain = await md();
  check("the note is written as the file has it, its parts' comments too", plain === (await page.evaluate(() => window.__in)), plain.slice(0, 300));
  check("its parts are named around their blocks, its sections are not made", /^p,dk_part\(stats\)\[b\],h2,/.test(await structure()), await structure());
  check(
    "a part's comment is not shown",
    !(await page.evaluate(() => document.querySelector(".ProseMirror").textContent.includes("part:"))),
  );
  const partBox = await page.evaluate(() => {
    const part = document.querySelector('.ProseMirror > .dk-part[data-part="stats"]');
    const list = part?.querySelector(":scope > ul");
    const r = part?.getBoundingClientRect();
    return { list: !!list, height: r?.height ?? 0, heading: document.querySelector('.ProseMirror > .dk-part[data-part="phases"]')?.classList.contains("dk-heading") };
  });
  check("a part is a box around its block, with the block's height", partBox.list && partBox.height > 20, JSON.stringify(partBox));
  check("a part holding a heading says so, so what follows sits flush under it", partBox.heading === true, JSON.stringify(partBox));

  const plainGap = await page.evaluate(() => {
    const h = [...document.querySelectorAll(".ProseMirror h2")].find((x) => x.textContent === "Sign-ups by week");
    const next = h.nextElementSibling;
    return Math.round(next.getBoundingClientRect().top - h.getBoundingClientRect().bottom);
  });
  await load("?view=0", (await page.evaluate(() => window.__in)).replace("<!-- part: weekly -->\n", ""));
  const unnamedGap = await page.evaluate(() => {
    const h = [...document.querySelectorAll(".ProseMirror h2")].find((x) => x.textContent === "Sign-ups by week");
    const next = h.nextElementSibling;
    return Math.round(next.getBoundingClientRect().top - h.getBoundingClientRect().bottom);
  });
  check(`a named block sits where it would unnamed (${plainGap} vs ${unnamedGap} px under its heading)`, plainGap === unnamedGap);

  const first = async (note) => {
    await load("?view=0", note);
    return page.evaluate(() => {
      const block = document.querySelector(".ProseMirror .dk-first-block:not(.dk-part)");
      return { tag: block?.tagName, top: Math.round(block.getBoundingClientRect().top - document.querySelector(".ProseMirror").getBoundingClientRect().top) };
    });
  };
  const namedFirst = await first("<!-- part: lead -->\nThe first words.\n\nMore.\n");
  const unnamedFirst = await first("The first words.\n\nMore.\n");
  check("a named first block sits flush, as an unnamed one", namedFirst.tag === "P" && namedFirst.top === unnamedFirst.top, `${JSON.stringify(namedFirst)} vs ${JSON.stringify(unnamedFirst)}`);

  // As the editor writes lists and lines of markup, so that only the parts are tried.
  const asWritten = "<!--part:stats-->\n* one\n\n<!-- part: Stats -->\n\n* two\n\n<!-- part: a -->\n\n<!-- part: b -->\n\nText\n";
  await load("?view=0", asWritten);
  await flush();
  check("a part's comment is written back as the file had it, a name that is not a part's left alone", (await md()) === asWritten, JSON.stringify(await md()));
  check("…two in a row: the second names the block", /dk_part\(b\)\[p\]/.test(await structure()) && /dk_part\(stats\)/.test(await structure()), await structure());

  await load("?view=0");
  const handle = await page.evaluate(async () => {
    const list = document.querySelector('.ProseMirror > .dk-part[data-part="stats"] li');
    const r = list.getBoundingClientRect();
    return { x: r.left + 30, y: r.top + r.height / 2, top: r.top };
  });
  await page.mouse.move(handle.x, handle.y);
  await page.waitForTimeout(300);
  const shown = await page.evaluate(() => {
    const h = document.querySelector(".milkdown-block-handle");
    if (!h) return null;
    const r = h.getBoundingClientRect();
    return { top: r.top, height: r.height, visible: getComputedStyle(h).display !== "none" && r.height > 0 };
  });
  check("the block handle comes to a named block", !!shown?.visible && Math.abs(shown.top - handle.top) < 40, JSON.stringify(shown));

  /* ---------- Folded while the view is shown ---------- */

  await load();
  await flush();
  check("the fold writes the Markdown byte for byte as the flat note", (await md()) === plain);
  const folded = await structure();
  check("the note is folded: a lead, then sections", /^dk_lead\[p,dk_part\(stats\)\[b\]\],dk_section\[h2,dk_body\[p,b\]\]/.test(folded), folded);
  check("a named heading's section holds its name", folded.includes("dk_section(phases)") && folded.includes("dk_section(faq)"), folded);
  check(
    "the sections are drawn as sections",
    await page.evaluate(() => !!document.querySelector(".ProseMirror.dk-viewed > section.level-2.phases > .body > section.level-3")),
  );
  await setView(false);
  check("the plain note is flat again", !(await structure()).includes("dk_section"), await structure());
  await flush();
  check("…and its Markdown is the same", (await md()) === plain);
  await setView(true);
  check("the view comes back folded", (await structure()) === folded, await structure());

  /* ---------- Typing and the keys at a section's edge ---------- */

  await caret("What has to be true on launch day", "What has to be true".length);
  await type(" ALWAYS");
  await flush();
  check("typing in a section", (await md()).includes("What has to be true ALWAYS on launch day."));
  check("…leaves the fold as it was", (await structure()) === folded, await structure());

  await page.waitForTimeout(600);
  await caret("Goals", 5);
  await press("Enter");
  await type("Under the heading");
  await flush();
  check("Enter at a heading's end: a paragraph under it, in its section", (await md()).includes("## Goals\n\nUnder the heading\n\nWhat has to be true"), (await md()).slice(0, 400));

  await page.waitForTimeout(600);
  await caret("Under the heading", 0);
  await press("Backspace");
  await flush();
  check("Backspace at a body's start joins it to the heading, as in the plain note", (await md()).includes("## GoalsUnder the heading\n"), (await md()).slice(0, 400));

  await page.waitForTimeout(600);
  await caret("No new support load in the first week");
  await page.keyboard.press("Delete");
  await page.waitForTimeout(80);
  await flush();
  const afterDelete = await md();
  check("Delete at a body's end acts as in the plain note", afterDelete.includes("No new support load in the first week") && (await structure()).startsWith("dk_lead"), afterDelete.slice(0, 500));

  const viewedEdits = await md();
  const viewedUndos = await undoTo(plain);
  const foldedAfterUndo = await structure();
  // The same edits in the plain note, for the steps undo takes there.
  await load("?view=0");
  await caret("What has to be true on launch day", "What has to be true".length);
  await type(" ALWAYS");
  await page.waitForTimeout(600);
  await caret("Goals", 5);
  await press("Enter");
  await type("Under the heading");
  await page.waitForTimeout(600);
  await caret("Under the heading", 0);
  await press("Backspace");
  await page.waitForTimeout(600);
  await caret("No new support load in the first week");
  await page.keyboard.press("Delete");
  await page.waitForTimeout(80);
  await flush();
  const plainEdits = await md();
  const plainUndos = await undoTo(plain);
  check("the same edits give the same Markdown in the plain note", plainEdits === viewedEdits, `${JSON.stringify(plainEdits.slice(0, 300))}\n      ${JSON.stringify(viewedEdits.slice(0, 300))}`);
  check(`undo takes them back in as many steps as in the plain note (${viewedUndos} vs ${plainUndos})`, viewedUndos === plainUndos && viewedUndos < 12);
  check("…and the fold is as it was", foldedAfterUndo === folded, foldedAfterUndo);

  await load();
  await caret("No new support load in the first week");
  await press("Enter");
  await press("Enter");
  await type("## Risks");
  await press("Enter");
  await type("Sign-up gets slower");
  await flush();
  const sections = await page.evaluate(() => [...document.querySelectorAll(".ProseMirror > section.level-2 > h2")].map((h) => h.textContent));
  check("a heading typed in a section opens a new section", sections.includes("Risks") && sections.length === 5, sections.join(" | "));
  check("…written as plain Markdown", (await md()).includes("## Risks\n\nSign-up gets slower\n"), (await md()).slice(0, 700));
  check("undo takes the new section back", (await undoTo(plain)) < 12);

  await caret("Rebuild the first-run screens. Cut the tour to three steps.");
  await press("Enter");
  await type("> [!tip]");
  await press("Enter");
  await type("Keep it short");
  await flush();
  check("a callout typed in a section", (await md()).includes("> [!TIP]\n> Keep it short") || (await md()).includes("> [!tip]\n> Keep it short"), (await md()).slice(600, 1100));
  check("…stays in its section", /dk_section\[h3,dk_body\[p,c/.test(await structure()), await structure());
  await undoTo(plain);

  // Each key at each kind of edge: the same Markdown as in the plain note.
  const small = "## A\n\n* one\n\n* two\n\n## B\n\ntext\n\n> quoted\n\n### C\n\nlast\n";
  const parity = async (name, act) => {
    const after = [];
    for (const query of ["?view=0", ""]) {
      await load(query, small);
      await act();
      await flush();
      after.push(await md());
    }
    const shape = await structure();
    check(`${name}: as in the plain note`, after[0] === after[1] && after[0] !== small, `${JSON.stringify(after[0])}\n      ${JSON.stringify(after[1])}`);
    check(`…and the note stays folded right`, /^dk_section\[h2,dk_body\[/.test(shape), shape);
  };
  await parity("Backspace at the start of a list that opens a section", async () => {
    await caret("one", 0);
    await press("Backspace");
  });
  await parity("Delete at the end of a list that ends a section", async () => {
    await caret("two");
    await press("Delete");
  });
  await parity("Delete at the end of a quote that ends a section", async () => {
    await caret("quoted");
    await press("Delete");
  });
  await parity("Backspace at a body's start", async () => {
    await caret("text", 0);
    await press("Backspace");
  });
  await parity("Enter in the middle of a heading", async () => {
    await caret("B", 0);
    await press(LINE_END);
    await press("ArrowLeft");
    await press("Enter");
  });
  await parity("Backspace over a selection from one section into another", async () => {
    await caret("two", 1);
    await page.keyboard.down("Shift");
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.up("Shift");
    await press("Backspace");
  });

  /* ---------- Kept as written, folded ---------- */

  // A heading right above its words, a list and a table spelled as an agent
  // might: an edit while the view is shown writes only what it changed, as
  // an edit to the plain note does (src/asWritten.ts).
  const AS_WRITTEN =
    "Intro words.\n\n<!-- part: phases -->\n## Plan\nRight under the heading.\n\n<!-- part: stats -->\n*   **42%**  done\n*   **60%** target\n\n## Other\nText *here*.\n\n<!-- part: weekly -->\n|Week|N|\n|-|-|\n|1|2|\n|3|4|\n";
  await load("", AS_WRITTEN);
  await flush();
  check("a viewed note is written as the file has it", (await md()) === AS_WRITTEN, JSON.stringify(await md()));
  await caret("Right under");
  await type("Z");
  await flush();
  let expected = AS_WRITTEN.replace("Right under", "Right underZ");
  check("words under a named heading: only they change", (await md()) === expected, JSON.stringify(await md()));
  await caret("60%");
  await type("Y");
  await flush();
  const listed = await md();
  check(
    "an item of a named list: the others as the file has them",
    listed.includes("<!-- part: stats -->\n*   **42%**  done\n* **60%Y** target\n\n## Other") && listed.replace("* **60%Y**", "*   **60%Y**") === expected.replace("60%", "60%Y"),
    JSON.stringify(listed),
  );
  expected = listed;
  await caret("3", 0, ".ProseMirror table");
  await type("Q");
  await flush();
  const tabled = await md();
  check(
    "a row of a named table: the others as the file has them",
    tabled.endsWith("<!-- part: weekly -->\n|Week|N|\n|-|-|\n|1|2|\n| Q3 | 4 |\n") && tabled.startsWith(expected.slice(0, expected.indexOf("|Week"))),
    JSON.stringify(tabled),
  );
  await setView(false);
  await flush();
  check("…and the plain note writes it the same", (await md()) === tabled, JSON.stringify(await md()));

  /* ---------- Comments and find ---------- */

  await load();
  await caret("Halve the time", 0);
  await page.keyboard.down("Shift");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  const made = await page.evaluate(() => window.__handle.current.commentSelection());
  await page.waitForTimeout(300);
  await page.keyboard.type("A comment in a section");
  await page.waitForTimeout(100);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(300);
  await flush();
  const withComment = await md();
  check("a comment on words in a section", made && /\{==Halve?==\}/.test(withComment), withComment.slice(0, 600));
  await setView(false);
  await flush();
  check("…is the same comment in the plain note", (await md()) === withComment);
  await setView(true);

  const hits = async () => {
    await page.evaluate(() => window.__handle.current.setSearch("the", false));
    await page.waitForTimeout(200);
    const n = await page.evaluate(() => document.querySelectorAll(".ProseMirror .search-match, .ProseMirror [class*=search]").length);
    await page.evaluate(() => window.__handle.current.clearSearch());
    return n;
  };
  const viewedHits = await hits();
  await setView(false);
  const plainHits = await hits();
  check(`find finds as much folded as flat (${viewedHits} vs ${plainHits})`, viewedHits > 0 && viewedHits === plainHits);
}

/* ---------- A view drawn ---------- */

if (part("draw")) {
  // Every block the structure has, as views-note.md lacks.
  const KITCHEN = [
    "Intro words.",
    "",
    "<!-- part: todo -->",
    "- [ ] first task",
    "- [x] done task",
    "",
    "## Notes",
    "",
    "> A quote",
    "",
    "> [!TIP]",
    "> A tip",
    "",
    "<!-- part: code -->",
    "```js",
    "let a = 1;",
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "",
    "---",
    "",
    "<!-- part: closing -->",
    "Last words.",
    "",
    "### Deeper",
    "",
    "1. one",
    "2. two",
    "",
    "- loose one",
    "",
    "  with more",
    "",
    "- loose two",
    "",
  ].join("\n");
  const picks = async (selectors) => {
    for (const selector of selectors) {
      const r = await page.evaluate((s) => window.__pick(s), selector);
      if (typeof r === "string") check(`"${selector}" is read`, false, r);
      else check(`"${selector}" picks in the editor what it picks in the structure (${r.want.length})`, r.want.join() === r.got.join(), `structure: ${r.want.join(" ")}\n      editor:    ${r.got.join(" ")}`);
    }
  };

  // Folded with a view that has no stylesheet, a note looks as it does plain.
  const tops = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".ProseMirror :is(h1, h2, h3, p, hr, blockquote, li, table, .milkdown-code-block, .callout)")]
        .map((e) => `${e.tagName}:${Math.round(e.getBoundingClientRect().top)}`)
        .join(" "),
    );
  // Read once nothing moves: a diagram is drawn a beat after the note.
  const steadyTops = async () => {
    let was = await tops();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(150);
      const now = await tops();
      if (now === was) return now;
      was = now;
    }
    return was;
  };
  for (const [name, note] of [["the Launch plan", ""], ["a note with every kind of block", KITCHEN]]) {
    await load("?view=0", note);
    const plainTops = await steadyTops();
    await load("", note);
    const foldedTops = await steadyTops();
    check(`${name} folded, with no stylesheet, has every block where it is plain`, plainTops === foldedTops, `${plainTops}\n      ${foldedTops}`);
  }

  await load("?draw=launch");
  const outlines = await page.evaluate(() => window.__outlines());
  check("the structure read off the editor is the one read off the Markdown", outlines.editor === outlines.markdown, `${outlines.editor}\n      ${outlines.markdown}`);
  await picks([
    "section", "section.level-2", "section.level-3", "header", "header > p", "header p", "header > *", "header > :last-child",
    "header > p + *", "p + ul", "p + .stats", "header > .stats", "header > ul:last-child", "header > :nth-child(2)",
    ".body", ".body > p", ".body > :first-child", ".body > :last-child", ".body > :not(p)", ".body > .table:first-child",
    "section > h2", "h2 + .body", "h3 ~ .body", "h2 + .body > .weekly", ".body > .weekly:only-child", ".body > .table",
    ".stats", "ul.stats", ".stats li", ".stats > *", ".stats > * + *", ".stats :not(.task)", ".stats p", "li", "ul", "li p",
    ".weekly", ".table", ".weekly table", ".weekly > *", ".weekly > :first-child", ".weekly td", ".weekly th",
    ".weekly td:last-child", ".weekly td:first-child", ".weekly tr", ".weekly *",
    "section.phases", ".phases section", ".phases > .body > section", ".phases > .body > section:first-child",
    ".phases > .body > section:nth-child(2)", ".phases > .body > section:last-of-type", ".faq section + section",
    ".faq section ~ section", "section + section", "header + section", "h2:first-child", "p:first-of-type", "*",
    ".title", ".tags", ".note > *", ".note > :first-child", ".note > :nth-child(2)", ".title + .tags", ".tags + *", ".tags ~ section",
    ".note > :not(.title, .tags)", ":not(.title)",
  ]);

  await load("?draw=launch", KITCHEN);
  await picks([
    "li.task", 'li[data-checked="true"]', ".todo li", ".todo .task", ".todo > .task", ".todo > :not(.task)", "blockquote",
    "blockquote > p", "blockquote p", ".callout", ".callout-tip", ".callout-body", ".callout > .callout-body",
    ".callout-body > p", ".callout > *", "pre", "figure", "pre + figure", ".code + figure", "figure + hr", "hr + p",
    "hr + .closing", "hr ~ p", ".code", ".closing + section", "p:first-of-type", "p:last-of-type", "pre:first-of-type",
    "figure:only-of-type", ".body > :nth-child(3)", ".body > :nth-last-child(2)", ".body > p:only-of-type", "ol", "ol li",
    "ol li p", "section section", ":is(pre, figure)", ".body > :is(pre, .code)", "ul li", "li p + p", "header > .todo",
    "header > :last-child", "*",
  ]);

  /* The Launch plan drawn. */
  await load("?draw=launch&view=0");
  await flush();
  const plainMd = await md();
  await load("?draw=launch");
  await flush();
  check("drawing writes the Markdown byte for byte as the plain note", (await md()) === plainMd);
  const look = await page.evaluate(() => {
    const root = document.querySelector(".ProseMirror");
    const card = (words) => [...root.querySelectorAll("section.level-2")].find((x) => x.querySelector("h2").textContent === words).getBoundingClientRect();
    const style = document.querySelector("style[data-dk-view]")?.textContent ?? "";
    return {
      id: root.id,
      scoped: style.includes(`#${root.id}`) && !/^\s*section/m.test(style),
      side: Math.round(card("Goals").top) === Math.round(card("Sign-ups by week").top) && card("Goals").left < card("Sign-ups by week").left,
      handle: getComputedStyle(document.querySelector(".milkdown-block-handle") ?? document.body).display,
    };
  });
  check("the view's stylesheet is in the page, scoped to this editor", look.id.startsWith("dk-view-") && look.scoped, JSON.stringify(look));
  check("…and lays the note out: two cards side by side", look.side, JSON.stringify(look));
  check("the block handle is not shown in a drawn note", look.handle === "none", look.handle);

  const tabs = () =>
    page.evaluate(() => {
      const holder = document.querySelector(".ProseMirror section.phases");
      return {
        tabs: holder?.hasAttribute("data-tabs"),
        active: [...holder.querySelectorAll(":scope > .body > section")].map((x) => (x.hasAttribute("data-active") ? "*" : "") + x.querySelector("h3").textContent).join(" "),
        shown: [...holder.querySelectorAll(":scope > .body > section > .body")].map((x) => getComputedStyle(x).display !== "none"),
        add: !!holder.querySelector(":scope > .body > .dk-add-tab"),
      };
    });
  let t = await tabs();
  check("tabs: the first is shown, the others' bodies hidden", t.tabs && t.active === "*Build Test Launch" && t.shown.join() === "true,false,false", JSON.stringify(t));
  check("…with a + after them", t.add);
  await page.locator(".ProseMirror section.phases h3", { hasText: "Test" }).click();
  await page.waitForTimeout(150);
  t = await tabs();
  check("a click on a tab's label shows it", t.active === "Build *Test Launch" && t.shown.join() === "false,true,false", JSON.stringify(t));
  await page.evaluate(() => window.__handle.current.setSearch("three waves", false));
  await page.waitForTimeout(200);
  t = await tabs();
  check("a find's hit in a hidden tab shows that tab", t.active === "Build Test *Launch", JSON.stringify(t));
  await page.evaluate(() => window.__handle.current.clearSearch());

  const faq = () => page.evaluate(() => [...document.querySelectorAll(".ProseMirror section.faq > .body > section")].map((x) => `${x.hasAttribute("data-toggle") ? "t" : ""}${x.hasAttribute("data-open") ? "o" : ""}:${getComputedStyle(x.querySelector(":scope > .body")).display !== "none"}`).join(" "));
  check("toggles start closed, as the view says", (await faq()) === "t:false t:false", await faq());
  const chevron = await page.evaluate(() => {
    const h = document.querySelector(".ProseMirror section.faq > .body > section > h3");
    const r = h.getBoundingClientRect();
    return { x: r.left + 10, y: r.top + r.height / 2 };
  });
  await page.mouse.click(chevron.x, chevron.y);
  await page.waitForTimeout(150);
  check("a click on the chevron opens the section", (await faq()) === "to:true t:false", await faq());
  await page.mouse.click(chevron.x, chevron.y);
  await page.waitForTimeout(150);
  check("…and closes it again", (await faq()) === "t:false t:false", await faq());
  await page.evaluate(() => window.__handle.current.setSearch("shorter tour", false));
  await page.waitForTimeout(200);
  check("a find's hit in a closed section opens it", (await faq()) === "t:false to:true", await faq());
  await page.evaluate(() => window.__handle.current.clearSearch());
  await page.mouse.click(chevron.x, chevron.y);
  await page.waitForTimeout(150);
  await caret("after the test results are in");
  await type(" Soon.");
  await page.mouse.click(chevron.x, chevron.y);
  await page.waitForTimeout(150);
  check("closing a section with the caret in it moves the caret out", (await faq()).startsWith("t:false"), await faq());
  await press(`${MOD}+z`);
  await page.waitForTimeout(150);
  check("undo going back into a closed section opens it", (await faq()).startsWith("to:true"), await faq());

  /* Comments on words the view hides: the card waits by what shows, and
     picking it shows the words. */
  const comment = async (words, body) => {
    await caret(words, 0);
    await page.keyboard.down("Shift");
    for (let i = 0; i < words.length; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.up("Shift");
    await page.evaluate(() => window.__handle.current.commentSelection());
    await page.waitForTimeout(300);
    await page.keyboard.type(body);
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(300);
  };
  // Each made on words in sight (a caret can't stand in hidden words in
  // WebKit), then hidden again below.
  await page.locator(".ProseMirror section.phases h3", { hasText: "Launch" }).click();
  await page.waitForTimeout(150);
  await comment("three waves", "Why three?");
  const opener = await page.evaluate(() => {
    const section = document.querySelectorAll(".ProseMirror section.faq > .body > section")[1];
    if (section.hasAttribute("data-open")) return null;
    const r = section.querySelector(":scope > h3").getBoundingClientRect();
    return { x: r.left + 10, y: r.top + r.height / 2 };
  });
  if (opener) await page.mouse.click(opener.x, opener.y);
  await page.waitForTimeout(150);
  await comment("shorter tour", "How short?");
  // The caret to the first tab: a click right after a card's box lost
  // its focus by script would only bring the focus back.
  await caret("Build", 0, ".ProseMirror section.phases");
  await page.waitForTimeout(150);
  // Close the open sections, each chevron found where it is now.
  for (let i = 0; i < 2; i++) {
    const at = await page.evaluate((i) => {
      const section = document.querySelectorAll(".ProseMirror section.faq > .body > section")[i];
      if (!section.hasAttribute("data-open")) return null;
      const r = section.querySelector(":scope > h3").getBoundingClientRect();
      return { x: r.left + 10, y: r.top + r.height / 2 };
    }, i);
    if (at) await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(400);
  const cards = () =>
    page.evaluate(() => {
      const top = (el) => Math.round(el.getBoundingClientRect().top);
      const card = (words) => [...document.querySelectorAll(".comment-card")].find((c) => c.textContent.includes(words));
      const label = document.querySelectorAll(".ProseMirror section.phases > .body > section > h3")[2];
      const asked = document.querySelectorAll(".ProseMirror section.faq > .body > section")[1];
      return {
        waves: top(card("Why three?")) - top(label),
        tour: top(card("How short?")) - top(asked),
      };
    });
  t = await tabs();
  const hidden = await cards();
  check(
    "a comment in a hidden tab or a closed section: its card lines up with the tab's label and the heading",
    t.active === "*Build Test Launch" && (await faq()) === "t:false t:false" && Math.abs(hidden.waves) <= 2 && Math.abs(hidden.tour) <= 2,
    JSON.stringify({ ...hidden, active: t.active, faq: await faq() }),
  );
  await page.locator(".comment-card", { hasText: "Why three?" }).click();
  await page.waitForTimeout(300);
  t = await tabs();
  check("picking its card shows the tab", t.active === "Build Test *Launch", JSON.stringify(t));
  await page.locator(".comment-card", { hasText: "How short?" }).click();
  await page.waitForTimeout(300);
  const shown = await page.evaluate(() => {
    const words = [...document.querySelectorAll(".ProseMirror section.faq p")].find((p) => p.textContent.includes("shorter tour"));
    const r = words.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
  });
  check("…and opens the closed section, its words in sight", (await faq()) === "t:false to:true" && shown, await faq());

  const values = () =>
    page.evaluate(() => {
      const table = document.querySelector(".ProseMirror .weekly");
      const cells = [...table.querySelectorAll("td")].map((td) => {
        const s = getComputedStyle(td);
        return [td.dataset.value ?? "", s.getPropertyValue("--n").trim(), s.getPropertyValue("--max").trim(), s.getPropertyValue("--min").trim(), s.getPropertyValue("--sum").trim()].join("/");
      });
      return { cells, head: [...table.querySelectorAll("th")].map((th) => th.dataset.value ?? "-").join() };
    });
  let v = await values();
  check(
    "values: each cell's words and number, with its column's span",
    v.cells.join(" ") === "Week 1//// 120/120/240/120/690 Week 2//// 180/180/240/120/690 Week 3//// 150/150/240/120/690 Week 4//// 240/240/240/120/690",
    v.cells.join(" "),
  );
  check("…the header row is not read", v.head === "-,-", v.head);
  await caret("240");
  await type("0");
  v = await values();
  check("typing a new largest number: the whole column takes it", v.cells[7] === "2400/2400/2400/120/2850" && v.cells[1] === "120/120/2400/120/2850", v.cells.join(" "));
  await press("Backspace");
  await caret("Week 4");
  await type("!");
  v = await values();
  check("typing words: the cell's value", v.cells[6] === "Week 4!////" && v.cells[7] === "240/240/240/120/690", v.cells.join(" "));
  await flush();
  check("…in the Markdown as typed", /\| Week 4! +\| 240 +\|/.test(await md()), await md());

  await page.locator(".ProseMirror section.phases .dk-add-tab").dispatchEvent("mousedown");
  await page.waitForTimeout(150);
  await type("Review");
  await flush();
  t = await tabs();
  check("the + adds a tab, shown, its label to type", t.active === "Build Test Launch *Review", JSON.stringify(t));
  check("…a heading in the Markdown, and nothing else", (await md()).includes("a week apart.\n\n### Review\n\n<!-- part: faq -->"), (await md()).slice(-600));

  await setView(false);
  const plainLook = await page.evaluate(() => ({
    id: document.querySelector(".ProseMirror").id,
    style: document.querySelector("style[data-dk-view]")?.textContent ?? "",
    tabs: document.querySelectorAll("[data-tabs], [data-toggle], [data-value]").length,
    handle: document.querySelector(".milkdown")?.classList.contains("dk-drawn"),
  }));
  check("the plain note: nothing of the view is left", plainLook.id === "" && plainLook.style === "" && plainLook.tabs === 0 && !plainLook.handle, JSON.stringify(plainLook));
  await setView(true);
  check("the view drawn again", await page.evaluate(() => !!document.querySelector(".ProseMirror section.phases[data-tabs]")));
}

/* ---------- A long note ---------- */

// The caret put after `where` by a click, as a person would: a caret
// set by script at a cell's end types into the next row in WebKit.
async function clickAfter(where) {
  await caretAfterFound(where);
  await page.evaluate(() => getSelection().anchorNode.parentElement.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  await caret(where);
  const at = await page.evaluate(() => {
    const { anchorNode, anchorOffset } = getSelection();
    const last = document.createRange();
    last.setStart(anchorNode, anchorOffset - 1);
    last.setEnd(anchorNode, anchorOffset);
    const box = last.getBoundingClientRect();
    return { x: box.right - 1, y: box.top + box.height / 2 };
  });
  await page.mouse.click(at.x, at.y);
}
async function timeTyping(query, where) {
  await load(query);
  await clickAfter(where);
  await page.waitForTimeout(400);
  // From the key going down to the frame after it is drawn (as measure-table.mjs).
  const took = [];
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => {
      window.__letter = new Promise((resolve) => {
        addEventListener(
          "keydown",
          () => {
            const t = performance.now();
            requestAnimationFrame(() => {
              const c = new MessageChannel();
              c.port1.onmessage = () => resolve(performance.now() - t);
              c.port2.postMessage(0);
            });
          },
          { once: true, capture: true },
        );
        setTimeout(() => resolve(-1), 3000);
      });
    });
    await page.keyboard.type("x");
    took.push(await page.evaluate(() => window.__letter));
    await page.waitForTimeout(30);
  }
  await flush();
  if (!(await md()).includes(`${where}${"x".repeat(20)}`)) throw new Error(`the letters typed at "${where}" (${query}) did not land there`);
  if (took.includes(-1)) throw new Error(`a letter typed at "${where}" (${query}) never reached the editor`);
  took.sort((a, b) => a - b);
  return { median: took[10], worst: took[19] };
}

if (part("time")) {
  const rows = process.env.ROWS ?? "1000";
  // Plain, folded, folded, plain, and the better of each two: a Linux
  // Chromium build's own noise is as large as the difference looked for.
  async function both(where) {
    const plain = [],
      folded = [];
    for (const shown of [false, true, true, false]) {
      (shown ? folded : plain).push(await timeTyping(`?doc=big&rows=${rows}${shown ? "" : "&view=0"}`, where));
    }
    const best = (a) => a.reduce((x, y) => (y.median < x.median ? y : x));
    return [best(plain), best(folded)];
  }
  const [plainCell, viewCell] = await both("Item 500");
  const [plainPara, viewPara] = await both("What has to be true");
  const ms = (t) => `${t.median.toFixed(1)} ms (worst ${t.worst.toFixed(1)})`;
  times.push(`a letter in a cell of a ${rows}-row table: plain ${ms(plainCell)}, folded ${ms(viewCell)}`);
  times.push(`a letter in a paragraph of the same note: plain ${ms(plainPara)}, folded ${ms(viewPara)}`);
  // Folded costs no more than plain, give or take a frame's noise.
  check("typing in a cell costs what it costs plain", viewCell.median <= plainCell.median * 1.25 + 4, `${ms(viewCell)} vs ${ms(plainCell)}`);
  check("typing in a paragraph costs what it costs plain", viewPara.median <= plainPara.median * 1.25 + 4, `${ms(viewPara)} vs ${ms(plainPara)}`);

  await load(`?doc=big&rows=${rows}`);
  await flush();
  const bigFolded = await md();
  await load(`?doc=big&rows=${rows}&view=0`);
  await flush();
  check(`the ${rows}-row note's Markdown is the same folded`, (await md()) === bigFolded);
  const foldTime = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const start = performance.now();
        window.__setView(true);
        requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - start), 0));
      }),
  );
  times.push(`showing the view of the ${rows}-row note: ${foldTime.toFixed(0)} ms to the next frame`);
}

/* ---------- Islands (src/viewIslands.ts) ---------- */
if (part("islands")) {
  const ISLANDS = "?draw=launch&islands=1";
  /** The frame of the island whose markup holds `id`. */
  const islandFrame = async (id) => {
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      if (await f.evaluate((x) => !!document.getElementById(x), id).catch(() => false)) return f;
    }
    return null;
  };
  /** What the island told its page, and how often it was told. */
  const told = async (id) => {
    const f = await islandFrame(id);
    return f ? f.evaluate(() => ({ said: JSON.parse(document.body.dataset.said || "null"), calls: Number(document.body.dataset.calls || 0) })) : null;
  };
  const until = async (fn, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await page.waitForTimeout(50);
    }
    return false;
  };
  /** The words of the block the caret is in. */
  const caretIn = () => page.evaluate(() => getSelection().anchorNode?.parentElement?.closest("td, th, li, p, h1, h2, h3")?.textContent ?? null);
  const shown = (selector) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== "none"; }, selector);

  await load("?draw=launch");
  await flush();
  const without = await md();
  await load(ISLANDS);
  await until(async () => (await told("bars"))?.said && (await told("items"))?.said && (await told("words"))?.said);
  const bars = await told("bars");
  const items = await told("items");
  const words = await told("words");
  check(
    "an island above a table is told its columns and rows, a number where a cell holds one",
    JSON.stringify(bars?.said?.data) === JSON.stringify({ kind: "table", columns: ["Week", "Sign-ups"], rows: [["Week 1", 120], ["Week 2", 180], ["Week 3", 150], ["Week 4", 240]] }),
    JSON.stringify(bars),
  );
  check(
    "an island instead of a list is told its items",
    JSON.stringify(items?.said?.data) === JSON.stringify({ kind: "list", ordered: false, items: ["42% finish onboarding today", "60% is the target", "9 weeks to launch"], checked: [null, null, null] }),
    JSON.stringify(items),
  );
  check(
    "an island below a section is told its heading and its words",
    words?.said?.data?.kind === "section" && words.said.data.heading === "Questions" && words.said.data.text.includes("shorter tour") && words.said.data.text.includes("Who decides"),
    JSON.stringify(words),
  );
  const boxes = await page.evaluate(() =>
    [...document.querySelectorAll(".ProseMirror .dk-island")].map((b) => {
      const next = b.nextElementSibling;
      const before = b.previousElementSibling;
      return { height: b.querySelector("iframe").getBoundingClientRect().height, next: next?.dataset.part ?? next?.tagName ?? null, before: before?.tagName ?? null, failed: b.dataset.failed ?? null };
    }),
  );
  check(
    "each stands where its rule says: before the list's and the table's part, after the section; each as tall as it draws",
    boxes.length === 3 && boxes[0].next === "stats" && boxes[1].next === "weekly" && boxes[2].before === "SECTION" && boxes.every((b) => b.height > 20 && b.height < 400 && !b.failed),
    JSON.stringify(boxes),
  );
  check("the list an island stands in for is hidden", (await shown(".ProseMirror ul.stats")) === false);
  await flush();
  check("islands leave the Markdown as it was", (await md()) === without);

  // A select from the island's script alone (no click or key in it) is
  // refused: later than a driver's evaluate counts as a person's gesture.
  await caret("What has to be true", 4);
  const was = await caretIn();
  await (await islandFrame("bars")).evaluate(() => setTimeout(() => window.doklin.select({ row: 0, column: 1 }), 5500));
  await page.waitForTimeout(6000);
  check("a script cannot move the caret by itself", (await caretIn()) === was, `${await caretIn()}`);

  // Typing in a cell tells the island; typing elsewhere does not.
  const callsBefore = (await told("bars")).calls;
  await caret("No new support load");
  await type(" at all");
  await page.waitForTimeout(400);
  check("typing outside an island's block tells it nothing", (await told("bars")).calls === callsBefore, `${(await told("bars")).calls} vs ${callsBefore}`);
  await clickAfter("240");
  await type("0");
  const fed = await until(async () => (await told("bars")).said.data.rows[3][1] === 2400);
  check("typing in a cell tells the island the new number", fed, JSON.stringify((await told("bars")).said.data.rows));
  const barText = await (await islandFrame("bars")).evaluate(() => document.querySelectorAll(".bar")[3].textContent);
  check("and it draws it", barText === "Week 4: 2400", barText);

  // A click in the drawing puts the caret in the cell it reads.
  await (await islandFrame("bars")).locator(".bar").nth(1).click();
  await page.waitForTimeout(300);
  const inCell = await page.evaluate(() => ({ cell: getSelection().anchorNode?.parentElement?.closest("td")?.textContent, focused: document.activeElement?.classList.contains("ProseMirror") }));
  check("a click on a bar puts the caret in its cell, in the editor", inCell.cell === "180" && inCell.focused, JSON.stringify(inCell));

  // Instead: the list shows while the caret is in it, and hides after.
  await page.waitForTimeout(1200);
  await (await islandFrame("items")).locator("#items").click();
  await page.waitForTimeout(300);
  const inList = await caretIn();
  check("a click on the island shows the list it stands for, the caret in its item", (await shown(".ProseMirror ul.stats")) && inList === "60% is the target", `${inList}`);
  await caret("What has to be true", 4);
  await page.waitForTimeout(200);
  check("the caret leaving the list hides it again", (await shown(".ProseMirror ul.stats")) === false);
  await page.evaluate(() => window.__handle.current.setSearch("is the target", false));
  await page.waitForTimeout(200);
  check("a find's hit in it shows it", await shown(".ProseMirror ul.stats"));
  await page.evaluate(() => window.__handle.current.clearSearch());
  await caret("What has to be true", 4);
  await page.waitForTimeout(200);

  // The theme: told again in the new one.
  const light = (await told("bars")).said.text1;
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  const darkened = await until(async () => (await told("bars")).said.text1 !== light);
  check("a new theme is told to every island", darkened && (await told("words")).calls >= 2, `${light} -> ${(await told("bars")).said.text1}`);
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));

  // The plain note has no islands; the view draws them again.
  await setView(false);
  const plain = await page.evaluate(() => ({ boxes: document.querySelectorAll(".dk-island").length, hidden: document.querySelectorAll("[data-dk-island-source]").length }));
  await setView(true);
  const again = await until(async () => (await told("bars"))?.said?.data?.rows?.[3]?.[1] === 2400);
  check("the plain note has no islands, and the view draws them again", plain.boxes === 0 && plain.hidden === 0 && again, JSON.stringify(plain));

  // An island with no page, or a page that never answers, says so.
  await load(`${ISLANDS}&island=none`);
  const none = await page.evaluate(() => [...document.querySelectorAll(".dk-island")].map((b) => b.dataset.failed));
  check("with no island page, each island says it can't be shown", none.length === 3 && none.every((t) => t === "This drawing can't be shown here."), JSON.stringify(none));
  await load(`${ISLANDS}&island=/verify-harness/no-such-island.txt`);
  await page.waitForTimeout(4500);
  const stuck = await page.evaluate(() => [...document.querySelectorAll(".dk-island")].map((b) => b.dataset.failed));
  check("a page that never says it is ready is given up", stuck.length === 3 && stuck.every((t) => t === "This drawing could not start."), JSON.stringify(stuck));

  // Typing beside an island over a long table costs what it costs without.
  const rows = process.env.ROWS ?? "1000";
  const best = async (query) => {
    const a = await timeTyping(query, "Item 500");
    const b = await timeTyping(query, "Item 500");
    return a.median < b.median ? a : b;
  };
  const drawnOnly = await best(`?doc=big&rows=${rows}&draw=launch`);
  const withIsland = await best(`?doc=big&rows=${rows}&draw=launch&islands=1`);
  const fedBig = await told("count");
  const ms = (t) => `${t.median.toFixed(1)} ms (worst ${t.worst.toFixed(1)})`;
  times.push(`a letter in a cell of a ${rows}-row table an island reads: ${ms(withIsland)}, the view without islands ${ms(drawnOnly)}`);
  check("typing in a table an island reads costs what it costs without", withIsland.median <= drawnOnly.median * 1.25 + 4, `${ms(withIsland)} vs ${ms(drawnOnly)}`);
  check("and the island over it was told as it was typed in, not on every letter", fedBig && fedBig.calls >= 2 && fedBig.calls < 20, JSON.stringify(fedBig));
}

/* ---------- The app: a note's view and its switch (tags.html) ---------- */
if (part("app")) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    permissions: ENGINE === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
  });
  const app = await ctx.newPage();
  app.on("pageerror", (e) => errors.push(e.message));
  const LIB = "/Team notes/Library";
  const GARDEN = `${LIB}/Garden.md`;
  const pane = () => app.locator(".editor-pane.is-focused");
  const note = () => pane().locator(".ProseMirror");
  const sw = () => app.locator('.tab-bar [data-testid="note-view-switch"]');
  const toggle = () => sw().locator(".note-view-toggle");
  const label = () => app.locator(".tab.is-active .tab-label").innerText();
  const wait = async (fn, what) => {
    for (let i = 0; i < 60; i++) {
      if (await fn().catch(() => false)) return true;
      await app.waitForTimeout(100);
    }
    console.log(`      (waited for ${what})`);
    return false;
  };
  const drawn = () => note().evaluate((el) => el.id.startsWith("dk-view-") && el.querySelectorAll("section[data-toggle]").length);
  const clipboard = () => app.evaluate(() => navigator.clipboard.readText());
  const menuItem = (text) => app.locator(".tree-context-menu [role=menuitem]", { hasText: text });

  await app.goto(`${ORIGIN}/verify-harness/tags.html`);
  await wait(async () => (await label()) === "Launch plan" && (await note().count()) === 1, "the launch plan");
  await app.waitForTimeout(300);
  check("a note with no view has no switch", (await sw().count()) === 0);
  await app.locator(".tab.is-active").click({ button: "right" });
  await menuItem("Copy a prompt for a view").click();
  if (ENGINE === "chromium") {
    const made = await clipboard();
    check(
      "a note with none offers, on its tab, a prompt for an agent to make one, naming the note as doklin does",
      made.includes("make a custom view for the note “Launch plan” (Library/Launch plan)") && made.includes('doklin write "Library/Launch plan" --view') && made.includes("doklin help views"),
      made,
    );
  }

  // An html version from before custom views: the switch to it is there only
  // while the note has one, the page says where such pages went, and the
  // prompt on offer hands an agent its move to a view.
  const LAUNCH = `${LIB}/Launch plan.md`;
  const htmlSwitch = () => app.locator(".tab-bar .view-toggle");
  const leaving = () => app.locator('[data-testid="html-leaving"]');
  const moves = (text) =>
    text.includes("the page “Launch plan” (Library/Launch plan) is an html version from before custom views. Move it to a custom view of its note.") &&
    text.includes("doklin help html") &&
    text.includes('doklin write "Library/Launch plan" --view') &&
    text.includes('doklin rm "Library/Launch plan" --html');
  check("a note with no html version has no MD/HTML switch", (await htmlSwitch().count()) === 0 && (await leaving().count()) === 0);
  await app.evaluate((p) => window.__tags.writePage(p, "<!doctype html><html><body><h1>Launch, as a page</h1></body></html>"), LAUNCH);
  await wait(async () => (await htmlSwitch().count()) === 1, "the MD/HTML switch");
  check("one that has an html version has the switch, and the note stays in front, with nothing said over it", (await htmlSwitch().count()) === 1 && (await note().count()) === 1 && (await leaving().count()) === 0);
  await app.locator(".tab.is-active").click({ button: "right" });
  const offersMake = await menuItem("Copy a prompt for a view").count();
  await menuItem("Copy a prompt to move this page to a view").click();
  if (ENGINE === "chromium") {
    const moved = await clipboard();
    check("its tab offers a prompt to move the page to a view, in place of the one to make a view", offersMake === 0 && moves(moved), moved);
  }
  await htmlSwitch().locator('[role="tab"]', { hasText: "HTML" }).click();
  await wait(async () => (await leaving().count()) === 1, "the words over the page");
  check(
    "over the page: what became of such pages, and that an agent can move this one",
    (await leaving().locator(".version-banner-text").innerText()) === "A designed page is now a custom view of its note. Your agent can move this HTML page to one.",
  );
  await app.evaluate(() => navigator.clipboard.writeText("").catch(() => {}));
  await app.locator('[data-testid="html-leaving-copy"]').click();
  if (ENGINE === "chromium") {
    const moved = await clipboard();
    check("and its button copies the same prompt", moves(moved), moved);
  }
  await app.evaluate((p) => window.__tags.writePage(p, null), LAUNCH);
  await wait(async () => (await htmlSwitch().count()) === 0 && (await note().count()) === 1, "the note alone again");
  check("once the html version is gone the note is what shows, with no switch and nothing over it", (await htmlSwitch().count()) === 0 && (await leaving().count()) === 0 && (await note().count()) === 1);
  await app.locator(".tab.is-active").click({ button: "right" });
  check("and its tab offers the prompt to make a view again", (await menuItem("Copy a prompt for a view").count()) === 1 && (await menuItem("Copy a prompt to move this page to a view").count()) === 0);
  await app.keyboard.press("Escape");

  await app.locator(`[data-tree-path="${GARDEN}"]`).click();
  await wait(async () => (await label()) === "Garden" && (await drawn()) === 2, "the garden drawn");
  check(
    "a note with a view opens drawn, its switch on, no dot",
    (await drawn()) === 2 && (await toggle().getAttribute("aria-pressed")) === "true" && (await sw().locator(".note-view-dot").count()) === 0,
  );
  const before = await app.evaluate((p) => window.__tags.doc(p).text, GARDEN);
  await toggle().click();
  await wait(async () => (await drawn()) === false, "the plain note");
  const plainStored = await app.evaluate(() => localStorage.getItem("doklin:notes-shown-plain"));
  check(
    "one tap shows the plain note, kept on this device, and writes nothing",
    (await drawn()) === false &&
      (await toggle().getAttribute("aria-pressed")) === "false" &&
      JSON.parse(plainStored ?? "[]").includes(GARDEN) &&
      (await app.evaluate((p) => window.__tags.doc(p).text, GARDEN)) === before,
    plainStored,
  );
  await toggle().click();
  await wait(async () => (await drawn()) === 2, "the view again");
  check("and one more brings the view back", (await drawn()) === 2);

  await sw().locator(".note-view-more").click();
  await menuItem("Copy a prompt to change the view").click();
  if (ENGINE === "chromium") {
    const change = await clipboard();
    check(
      "its menu copies a prompt to change the view",
      change.includes("change the custom view of the note “Garden” (Library/Garden)") && change.includes('doklin read "Library/Garden" --view'),
      change,
    );
  }

  // An agent writes a view that no longer fits: drawn as written, with the dot.
  await app.evaluate((p) => window.__tags.writeView(p, `<view v="1">\n<toggle for=".nothing"/>\n</view>\n`), GARDEN);
  await wait(async () => (await sw().locator(".note-view-dot").count()) === 1, "the dot");
  check("a view written elsewhere is drawn at once, and the dot says it no longer fits", (await sw().locator(".note-view-dot").count()) === 1 && (await drawn()) === 0);
  await sw().locator(".note-view-more").click();
  await menuItem("Copy a prompt to fix the view").click();
  if (ENGINE === "chromium") {
    const fix = await clipboard();
    check("then the menu copies a prompt to fix it, with what no longer fits", fix.includes("no longer fits the note:\n- ") && fix.includes(".nothing"), fix);
  }
  await app.evaluate((p) => window.__tags.writeView(p, `<view v="1">\n<toggle for="section.level-2"/>\n</view>\n`), GARDEN);
  await wait(async () => (await sw().locator(".note-view-dot").count()) === 0 && (await drawn()) === 2, "the dot gone");
  check("a view that fits again has no dot", (await sw().locator(".note-view-dot").count()) === 0 && (await drawn()) === 2);

  // Removing it asks first.
  await sw().locator(".note-view-more").click();
  await menuItem("Remove the view").click();
  await wait(async () => (await app.locator('[data-testid="question-prompt"]').count()) === 1, "the question");
  await app.locator('[data-testid="question-no"]').click();
  await app.waitForTimeout(200);
  const kept = (await app.evaluate((p) => window.__tags.view(p), GARDEN)) !== null && (await sw().count()) === 1;
  await sw().locator(".note-view-more").click();
  await menuItem("Remove the view").click();
  await wait(async () => (await app.locator('[data-testid="question-prompt"]').count()) === 1, "the question");
  await app.locator('[data-testid="question-yes"]').click();
  await wait(async () => (await sw().count()) === 0, "the switch gone");
  check(
    "removing the view asks first; Cancel keeps it, and Remove takes it away and shows the note plain",
    kept && (await sw().count()) === 0 && (await drawn()) === false && (await app.evaluate((p) => window.__tags.view(p), GARDEN)) === null &&
      (await app.evaluate((p) => window.__tags.doc(p).text, GARDEN)) === before,
  );
  await ctx.close();
}

console.log(`\ndrive-views (${ENGINE}): ${failed} failed`);
if (times.length) console.log(times.map((t) => `TIME  ${t}`).join("\n"));
if (errors.length) console.log("PAGE ERRORS\n  " + [...new Set(errors)].slice(0, 8).join("\n  "));
await browser.close();
process.exit(failed || errors.length ? 1 : 0);
