// Custom views in the real editor (views.html): part names in a plain note,
// and the note folded into sections while its view is shown
// (src/viewSections.ts). The Markdown stays byte for byte what it was,
// the keys at a section's edge, undo, comments, find and callouts act as
// in the plain note, and typing in a long note costs what it costs plain.
//
//   ENGINE=chromium|webkit PORT=1420 node verify-harness/drive-views.mjs
//   PART=edits | PART=time   (the checks alone, or the timing alone)
//
// Needs the harness's vite server (CLAUDE.md). WebKit's run is the one that
// matters for the Mac and the iPhone; Chromium's for the browser.
import { chromium, webkit } from "playwright";

const ENGINE = process.env.ENGINE ?? "chromium";
const PORT = process.env.PORT ?? "1420";
const ORIGIN = process.env.HARNESS_ORIGIN ?? `http://localhost:${PORT}`;
const MOD = process.platform === "darwin" ? "Meta" : "Control";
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

if (process.env.PART !== "time") {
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
    await press("End");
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

/* ---------- A long note ---------- */

if (process.env.PART !== "edits") {
  async function timeTyping(query, where) {
    await load(query);
    await caretAfterFound(where);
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

console.log(`\ndrive-views (${ENGINE}): ${failed} failed`);
if (times.length) console.log(times.map((t) => `TIME  ${t}`).join("\n"));
if (errors.length) console.log("PAGE ERRORS\n  " + [...new Set(errors)].slice(0, 8).join("\n  "));
await browser.close();
process.exit(failed || errors.length ? 1 : 0);
