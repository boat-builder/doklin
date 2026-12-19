// SPIKE (custom views, never merged): the real editor holding a note with a
// custom view (views.html). Checks that the fold leaves the markdown as it
// was, that typing, the keys at a section's edge, undo, tabs, toggles,
// values, comments, find and tables work inside a view, and times typing in
// a long note with and without its view.
//
//   ENGINE=chromium|webkit  PORT=1420  node verify-harness/spike-views.mjs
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
const results = [];
function check(name, ok, detail = "") {
  const line = `${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`;
  results.push(line);
  console.log(line);
  if (!ok) failed++;
}

async function load(query = "", hash = "") {
  await page.goto(`${ORIGIN}/verify-harness/views.html${query}${hash ? "#" + encodeURIComponent(hash) : ""}`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 30000 });
  await page.waitForTimeout(400);
}
const md = () => page.evaluate(() => window.__md);
const flush = () => page.evaluate(() => window.__handle.current.flushMarkdown());
const structure = () =>
  page.evaluate(() => {
    const walk = (n, d) => n.type === "doc" ? (n.content ?? []).map((c) => walk(c, d + 1)).join(",") : (["dk_section", "dk_body", "dk_lead", "dk_part"].includes(n.type) ? `${n.type}${n.attrs?.part ? `(${n.attrs.part})` : ""}${n.attrs?.name ? `(${n.attrs.name})` : ""}[${(n.content ?? []).map((c) => walk(c, d + 1)).join(",")}]` : n.type === "heading" ? `h${n.attrs.level}` : n.type[0]);
    return walk(window.__doc(), 0);
  });

/** Put the caret in the editor at `offset` characters into the first text
 *  node holding `text` (inside `scope`, a selector in the editor). */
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
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
      return false;
    },
    { text, offset, scope },
  );
  await page.waitForTimeout(60);
  return ok;
}
/** Select `length` characters from `offset` into the first text holding
 *  `text`, by the document's positions (hidden text included). */
async function select(text, offset = 0, length = 0) {
  const ok = await page.evaluate(
    ({ text, offset, length }) => {
      const { view, TextSelection } = window.__pm;
      let at = -1;
      view.state.doc.descendants((n, pos) => {
        if (at >= 0) return false;
        if (n.isText && n.text.includes(text)) at = pos + n.text.indexOf(text);
        return true;
      });
      if (at < 0) return false;
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + offset, at + offset + length)).scrollIntoView());
      return true;
    },
    { text, offset, length },
  );
  await page.waitForTimeout(60);
  return ok;
}
async function type(keys) {
  await page.keyboard.type(keys, { delay: 5 });
  await page.waitForTimeout(80);
}
async function press(key, times = 1) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
  await page.waitForTimeout(80);
}

/* ---------- The markdown ---------- */
if (process.env.PART !== "time") {

await load("?view=0");
await flush();
const plain = await md();
await load();
await flush();
check("the fold writes the markdown byte for byte as the flat note", (await md()) === plain);
check(
  "the note is folded: a lead, then sections; parts named on sections",
  /^dk_lead\[p,dk_part\(stats\)\[b\]\],dk_section\[h2,dk_body/.test(await structure()),
  await structure(),
);
const folded = await structure();
check("named sections hold their part's name", folded.includes("dk_section(phases)") && folded.includes("dk_section(faq)"), folded);
await page.evaluate(() => window.__setView(window.__view, false));
await page.waitForTimeout(200);
check("the plain note is flat again", !(await structure()).includes("dk_section"), await structure());
await flush();
check("…and its markdown is the same", (await md()) === plain);
await page.evaluate(() => window.__setView(window.__view, true));
await page.waitForTimeout(200);
check("the view comes back folded", (await structure()) === folded, await structure());

/* ---------- Typing and the keys at a section's edge ---------- */

await caret("What has to be true on launch day", "What has to be true".length);
await type(" ALWAYS");
await flush();
check("typing in a card", (await md()).includes("What has to be true ALWAYS on launch day."));
check("…leaves the structure as it was", (await structure()) === folded, await structure());

await page.waitForTimeout(600);
await caret("Goals", 5);
await press("Enter");
await type("Under the heading");
await flush();
check("Enter at a heading's end: a paragraph under it, in its card", (await md()).includes("## Goals\n\nUnder the heading\n\nWhat has to be true"), (await md()).slice(0, 400));
check("…the fold stays right", (await structure()).replace(/dk_body\[p,p,/, "dk_body[p,") === folded || (await structure()).includes("dk_section[h2,dk_body[p,p,b]]"), await structure());

await page.waitForTimeout(600);
await caret("Under the heading", 0);
await press("Backspace");
await flush();
check("Backspace at a body's start joins it to the heading, as in the plain note", (await md()).includes("## GoalsUnder the heading\n"), (await md()).slice(0, 400));

const viewedEdits = await md();
const undoAll = async () => {
  let n = 0;
  for (; n < 12 && (await md()) !== plain; n++) {
    await press(`${MOD}+z`);
    await flush();
  }
  return n;
};
const viewedUndos = await undoAll();
const foldedAfterUndo = await structure();
// The same edits in the plain note, for the undo steps it takes there.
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
await flush();
const plainEdits = await md();
const plainUndos = await undoAll();
check("the same edits give the same markdown in the plain note", plainEdits === viewedEdits, plainEdits.slice(0, 300));
check(`undo takes them back in as many steps as in the plain note (${viewedUndos} vs ${plainUndos})`, viewedUndos === plainUndos && viewedUndos < 12);
await load();
check("…and the fold is as it was", foldedAfterUndo === folded, foldedAfterUndo);

// A new heading typed in a card opens a new card.
await caret("No new support load in the first week");
await press("Enter");
await press("Enter");
await type("## Risks");
await press("Enter");
await type("Sign-up gets slower");
await flush();
const s1 = await structure();
const cards = await page.evaluate(() => [...document.querySelectorAll(".ProseMirror > section.level-2 > h2")].map((h) => h.textContent));
check("a heading typed in a card opens a new card", cards.includes("Risks") && cards.length === 5, `${cards.join(" | ")}\n      ${s1}`);
await flush();
check("…written as plain markdown", (await md()).includes("## Risks\n\nSign-up gets slower\n"), (await md()).slice(0, 700));
for (let i = 0; i < 8 && (await md()) !== plain; i++) {
  await press(`${MOD}+z`);
  await flush();
}
check("undo takes the new card back", (await md()) === plain);

/* ---------- Tabs, toggles, values ---------- */

const activeTab = () => page.evaluate(() => document.querySelector(".ProseMirror section.phases section[data-active] > h3")?.textContent);
check("the first tab is shown", (await activeTab()) === "Build");
await caret("Test", 2, "section.phases");
check("a caret on a tab's label shows that tab", (await activeTab()) === "Test");
await caret("Run it with 200", 0, "section.phases");
await type("NOW ");
await flush();
check("typing in a tab", (await md()).includes("NOW Run it with 200"));
await press(`${MOD}+z`);

const faqOpen = () => page.evaluate(() => [...document.querySelectorAll(".ProseMirror section.faq section")].map((s) => s.hasAttribute("data-open")));
check("questions start closed", JSON.stringify(await faqOpen()) === "[false,false]", JSON.stringify(await faqOpen()));
const chevron = await page.evaluate(() => {
  const r = document.querySelector(".ProseMirror section.faq section > h3").getBoundingClientRect();
  return { x: r.left + 12, y: r.top + r.height / 2 };
});
await page.mouse.click(chevron.x, chevron.y);
await page.waitForTimeout(100);
check("the chevron opens a question", JSON.stringify(await faqOpen()) === "[true,false]", JSON.stringify(await faqOpen()));
await page.mouse.click(chevron.x, chevron.y);
await page.waitForTimeout(100);
check("…and closes it", JSON.stringify(await faqOpen()) === "[false,false]", JSON.stringify(await faqOpen()));
await caret("Who decides the launch date?", 4);
await press("End");
await press("ArrowDown");
await page.waitForTimeout(100);
const arrowed = await page.evaluate(() => getSelection().anchorNode?.parentElement?.closest("section")?.querySelector("h3")?.textContent);
check("ArrowDown from a closed question's label goes to the next label, past the hidden answer", (await faqOpen())[0] === false && /What if/.test(arrowed ?? ""), `${arrowed} ${JSON.stringify(await faqOpen())}`);
const answer = await page.evaluate(() => {
  let text = "";
  window.__pm.view.state.doc.descendants((n) => {
    if (!text && n.type.name === "dk_section" && n.attrs.level === 3 && n.firstChild.textContent.startsWith("Who decides")) text = n.lastChild.textContent.slice(0, 12);
    return !text;
  });
  return text;
});
await select(answer, 2);
await page.waitForTimeout(100);
check("a caret put in a closed answer opens it (nothing the caret is in stays hidden)", (await faqOpen())[0] === true, `${answer} ${JSON.stringify(await faqOpen())}`);

const bar = () => page.evaluate(() => [...document.querySelectorAll(".ProseMirror .weekly td[data-col]")].map((td) => td.getAttribute("style").replace(/\s/g, "")).join(" / "));
check("numbers reach the stylesheet", (await bar()).includes("--n:240;--max:240"), await bar());
await caret("240", 3, ".weekly");
await press("Backspace", 3);
await type("480");
await flush();
check("…and follow a number typed in its cell", (await bar()).includes("--n:480;--max:480") && (await bar()).includes("--n:240;--max:480") === false, await bar());
await press(`${MOD}+z`);
await press(`${MOD}+z`);

/* ---------- Comments and find ---------- */

await flush();
await page.evaluate(() => {
  const view = document.querySelector(".ProseMirror");
  view.focus();
});
await select("Halve the time", 0, 5);
const made = await page.evaluate(() => window.__handle.current.commentSelection());
await page.waitForTimeout(300);
await page.keyboard.type("A comment in a card");
await page.waitForTimeout(100);
await page.evaluate(() => document.activeElement?.blur());
await page.waitForTimeout(300);
await flush();
const withComment = await md();
check("a comment on words in a card", made && /\{==Halve==\}/.test(withComment), withComment.slice(0, 600));
await page.evaluate(() => window.__setView(window.__view, false));
await page.waitForTimeout(200);
await flush();
check("…is the same comment in the plain note", (await md()) === withComment && (await page.locator(".ProseMirror .critic-comment, .ProseMirror [data-thread]").count()) >= 0);
await page.evaluate(() => window.__setView(window.__view, true));
await page.waitForTimeout(200);

await page.evaluate(() => window.__handle.current.setSearch("the", false));
await page.waitForTimeout(200);
const hits = await page.evaluate(() => document.querySelectorAll(".ProseMirror .search-match, .ProseMirror [class*=search]").length);
await page.evaluate(() => window.__setView(window.__view, false));
await page.waitForTimeout(200);
await page.evaluate(() => window.__handle.current.setSearch("the", false));
await page.waitForTimeout(200);
const hitsPlain = await page.evaluate(() => document.querySelectorAll(".ProseMirror .search-match, .ProseMirror [class*=search]").length);
check("find finds as much in the view as in the plain note", hits > 0 && hits === hitsPlain, `${hits} vs ${hitsPlain}`);
await page.evaluate(() => window.__handle.current.clearSearch());

}
/* ---------- A long note ---------- */

if (process.env.PART === "edits") {
  console.log(`\nspike-views (${ENGINE}): ${failed} failed`);
  if (errors.length) console.log("PAGE ERRORS\n  " + [...new Set(errors)].slice(0, 8).join("\n  "));
  await browser.close();
  process.exit(failed ? 1 : 0);
}

async function timeTyping(query, where) {
  const t0 = Date.now();
  await load(query);
  console.log(`loaded ${query} in ${Date.now() - t0} ms`);
  if (!(await select(where, where.length))) throw new Error(`no "${where}" in the note`);
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (t) => {
      window.__frames.push(t - last);
      last = t;
      if (window.__frames.length < 400) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.waitForTimeout(800);
  await select(where, where.length);
  await page.waitForTimeout(400);
  // From the key going down to the frame after it is drawn (as measure-table.mjs).
  const times = [];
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
    times.push(await page.evaluate(() => window.__letter));
    await page.waitForTimeout(30);
  }
  await flush();
  const typed = await md();
  if (!typed.includes(`${where}${"x".repeat(20)}`)) throw new Error(`the letters typed at "${where}" (${query}) did not land there`);
  if (times.includes(-1)) throw new Error(`a letter typed at "${where}" (${query}) never reached the editor: ${times.map((t) => t.toFixed(0)).join(" ")}`);
  times.sort((a, b) => a - b);
  return { median: times[10], worst: times[19] };
}
const rows = process.env.ROWS ?? "1000";
const plainCell = await timeTyping(`?doc=big&rows=${rows}&view=0`, "Item 500");
const viewCell = await timeTyping(`?doc=big&rows=${rows}`, "Item 500");
const plainPara = await timeTyping(`?doc=big&rows=${rows}&view=0`, "What has to be true");
const viewPara = await timeTyping(`?doc=big&rows=${rows}`, "What has to be true");
results.push(`TIME  a letter in a cell of a ${rows}-row table: plain ${plainCell.median.toFixed(1)} ms (worst ${plainCell.worst.toFixed(1)}), viewed ${viewCell.median.toFixed(1)} ms (worst ${viewCell.worst.toFixed(1)})`);
results.push(`TIME  a letter in a paragraph of the same note: plain ${plainPara.median.toFixed(1)} ms (worst ${plainPara.worst.toFixed(1)}), viewed ${viewPara.median.toFixed(1)} ms (worst ${viewPara.worst.toFixed(1)})`);
await load(`?doc=big&rows=${rows}`);
await flush();
const bigViewed = await md();
await load(`?doc=big&rows=${rows}&view=0`);
await flush();
check(`the ${rows}-row note's markdown is the same folded`, (await md()) === bigViewed);
const foldTime = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const start = performance.now();
      window.__setView(window.__view, true);
      requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - start), 0));
    }),
);
results.push(`TIME  turning the view on in the ${rows}-row note: ${foldTime.toFixed(0)} ms to the next frame`);

console.log(`\nspike-views (${ENGINE}): ${failed} failed`);
console.log(results.filter((r) => r.startsWith("TIME")).join("\n"));
if (errors.length) console.log("PAGE ERRORS\n  " + [...new Set(errors)].slice(0, 8).join("\n  "));
await browser.close();
process.exit(failed ? 1 : 0);
