// Drives a table shown as a sheet (src/tableSheet.ts, src/tableSheetFrame.ts,
// the sheet's keys in src/tableCells.ts) against the real Editor: how it is
// opened and left, its layout, its manners with the pointer and the keys,
// its frame (row numbers, the strip, column edges), what it keeps in view
// only where its table says so (the header row, the first column), Wrap,
// what happens when the table changes under it, the spare cells past the
// table, a read-only one, and that 12,000 cells stay quick. Needs the repo-root vite dev server (port 1420, or PORT).
// ENGINE=webkit runs it in the engine the apps have; the default is Chromium.
import { chromium, webkit } from "playwright";
import { existsSync, mkdirSync, readFileSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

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
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
// WebKit's word that something watching a size will hear of a change a
// frame late. Nothing threw. It says so when a sheet is left for the note
// at rows the note has not drawn yet: it draws them in that same frame,
// after it has told the note's watchers the size, and the note grows. The
// same words are what a ResizeObserver of ours that changed the page would
// get, so they pass in the frames a sheet is left in and nowhere else: the
// page says how long ago that was.
const LATE = "ResizeObserver loop completed with undelivered notifications.";
const late = [];
await page.exposeFunction("__late", (since) => late.push(Math.round(since)));
await page.addInitScript((words) => {
  let sheet = false;
  let left = -Infinity;
  const tick = () => {
    const now = !!document.querySelector(".milkdown.is-sheet");
    if (sheet && !now) left = performance.now();
    sheet = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  addEventListener("error", (e) => {
    if (e.message === words) window.__late(performance.now() - left);
  });
}, LATE);
page.on("pageerror", (e) => {
  if (e.message === LATE) return;
  console.log("PAGEERROR:", e.message);
  step("no page error", false, e.message);
});

const ORIGIN = `http://localhost:${process.env.PORT ?? 1420}`;
const URL_BASE = `${ORIGIN}/verify-harness/sheet.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROWS = ".milkdown .dk-table table tbody tr";
const SHEET = ".milkdown .dk-sheet table tbody tr";
const MOD = process.platform === "darwin" ? "Meta" : "Control";
// A Mac's Home and End scroll the page; Cmd and an arrow go along the line.
const LINE_START = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";

// The harness's own note: a heading, a 40-row table of 12 columns under
// "Tasks", a line, and a small table under "People".
async function open(query = "", doc = "") {
  await page.goto("about:blank");
  await page.goto(`${URL_BASE}?${query}${doc ? "#" + encodeURIComponent(doc) : ""}`);
  await page.waitForSelector(ROWS, { timeout: 60000 });
  await sleep(400);
}
const md = async () => {
  await sleep(450);
  return page.evaluate(() => window.__md);
};
const cell = (r, c, rows = SHEET) => page.locator(`${rows}:nth-child(${r}) > :nth-child(${c})`);
const center = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
// A sheet's cell brought clear of the header row and the first column, as
// someone scrolling to it would have it, when it is not in view already.
const bring = (r, c) =>
  page.evaluate(([rows, r, c]) => {
    const wrap = document.querySelector(".editor-wrap");
    const port = wrap.getBoundingClientRect();
    const at = document.querySelector(`${rows}:nth-child(${r}) > :nth-child(${c})`).getBoundingClientRect();
    const head = document.querySelector(`${rows}:nth-child(1)`).getBoundingClientRect();
    const first = document.querySelector(`${rows}:nth-child(1) > :nth-child(1)`).getBoundingClientRect();
    const dy = r > 1 && (at.top < head.bottom || at.bottom > port.top + wrap.clientHeight) ? at.top - (port.top + wrap.clientHeight / 2) : 0;
    const dx = c > 1 && (at.left < first.right || at.right > port.left + wrap.clientWidth) ? at.left - (port.left + wrap.clientWidth / 2) : 0;
    if (dx || dy) wrap.scrollBy(dx, dy);
    return !!(dx || dy);
  }, [SHEET, r, c]);
const click = async (r, c, options = {}) => {
  if (await bring(r, c)) await sleep(200);
  const at = await center(cell(r, c));
  const { shift, ...rest } = options;
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.click(at.x, at.y, rest);
  if (shift) await page.keyboard.up("Shift");
  await sleep(120);
};
const text = (r, c, rows = SHEET) =>
  page.evaluate(([rows, r, c]) => {
    const copy = document.querySelector(`${rows}:nth-child(${r}) > :nth-child(${c})`).cloneNode(true);
    copy.querySelectorAll(".ProseMirror-trailingBreak").forEach((n) => n.remove());
    return copy.textContent;
  }, [rows, r, c]);
// The cells marked as selected, each as [row, column] counted from 1.
const selected = () =>
  page.evaluate((rows) =>
    [...document.querySelectorAll(`${rows} > .selectedCell`)].map((el) => [
      [...el.parentElement.parentElement.children].indexOf(el.parentElement) + 1,
      [...el.parentElement.children].indexOf(el) + 1,
    ]), ROWS);
// The cell that shows all it holds, and whether there is a caret in it.
const openCell = () =>
  page.evaluate((rows) => {
    const el = document.querySelector(`${rows} > .dk-sheet-open`);
    if (!el) return null;
    return {
      at: [[...el.parentElement.parentElement.children].indexOf(el.parentElement) + 1, [...el.parentElement.children].indexOf(el) + 1],
      typing: el.classList.contains("dk-sheet-typing"),
    };
  }, ROWS);
const shown = () => page.evaluate(() => !!document.querySelector(".milkdown .ProseMirror.dk-sheet-on"));
const facts = () => page.evaluate(() => document.querySelector("#facts").textContent);
const summary = () => page.evaluate(() => document.querySelector("#summary").textContent);
const rowCount = () => page.evaluate((rows) => document.querySelectorAll(rows).length, SHEET);
const scrollTo = async (left, top) => {
  await page.evaluate(([left, top]) => document.querySelector(".editor-wrap").scrollTo(left, top), [left, top]);
  await sleep(200);
};
// The widths the table's columns are drawn at: what comes before the room
// the spare columns take.
const widths = () =>
  page.evaluate(() => document.querySelector(".milkdown .dk-sheet").style.gridTemplateColumns.split("calc(")[0].trim().split(/\s+/).map((w) => parseFloat(w)));
const menuLabels = () => page.evaluate(() => [...document.querySelectorAll(".ctx-menu .ctx-item, .context-menu button, [role=menu] [role=menuitem]")].map((el) => el.textContent.trim()));
const closeMenu = async () => {
  await page.keyboard.press("Escape");
  await sleep(120);
};
const number = (n) => page.locator(`.sheet-number`, { hasText: new RegExp(`^${n}$`) });
// A sheet's grid past its table. A spare cell is no element: it is told by
// where it is, [row, column] counted from 1 as a cell's are, the table's
// own rows and columns first.
const grid = () =>
  page.evaluate((rows) => {
    const trs = [...document.querySelectorAll(rows)];
    const style = getComputedStyle(document.querySelector(".milkdown"));
    const box = (el) => el.getBoundingClientRect().toJSON();
    return {
      rows: trs.map((tr) => box(tr)),
      columns: [...document.querySelectorAll(".sheet-spare > .sheet-spare-column")].map((el) => box(el)),
      under: box(document.querySelector(".sheet-spare")),
      more: box(document.querySelector(".sheet-spare > .sheet-spare-more")),
      high: parseFloat(style.getPropertyValue("--dk-sheet-row")),
      wide: parseFloat(style.getPropertyValue("--dk-sheet-spare")),
      numbers: [...document.querySelectorAll(".sheet-spare-number")].map((el) => el.textContent),
    };
  }, SHEET);
const spareAt = async (r, c) => {
  const g = await grid();
  const row = g.rows[r - 1];
  const column = g.columns[c - 1];
  return {
    x: column ? (column.left + column.right) / 2 : g.more.left + (c - g.columns.length - 0.5) * g.wide,
    y: row ? (row.top + row.bottom) / 2 : g.under.top + (r - g.rows.length - 0.5) * g.high,
  };
};
const clickSpare = async (r, c) => {
  const at = await spareAt(r, c);
  await page.mouse.click(at.x, at.y);
  await sleep(120);
};
// The spare cell selected, by its outline: beside a row the row draws it,
// under the table the frame does. Null when none is.
const spare = () =>
  page.evaluate((rows) => {
    const trs = [...document.querySelectorAll(rows)];
    const width = trs[0].children.length;
    const beside = trs.findIndex((tr) => tr.classList.contains("dk-sheet-spare-row"));
    if (beside >= 0) return [beside + 1, width + Number(trs[beside].style.getPropertyValue("--dk-sheet-spare-at")) + 1];
    const on = document.querySelector(".sheet-spare .sheet-spare-on");
    if (!on) return null;
    const style = getComputedStyle(document.querySelector(".milkdown"));
    const at = on.getBoundingClientRect();
    const under = document.querySelector(".sheet-spare").getBoundingClientRect();
    const more = document.querySelector(".sheet-spare > .sheet-spare-more").getBoundingClientRect();
    const strip = [...document.querySelectorAll(".sheet-spare > .sheet-spare-column")].indexOf(on.parentElement);
    return [
      trs.length + Math.round((at.top - under.top) / parseFloat(style.getPropertyValue("--dk-sheet-row"))) + 1,
      strip >= 0 ? strip + 1 : width + Math.round((at.left - more.left) / parseFloat(style.getPropertyValue("--dk-sheet-spare"))) + 1,
    ];
  }, SHEET);
// Something pasted where the selection is.
const paste = async (text) => {
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  await sleep(200);
};
// One of the bar's tools, asked for by its name as the bar asks.
const tool = async (name) => {
  await page.evaluate((name) => window.__tool(name), name);
  await sleep(250);
};
// What the editor says the bar's Freeze list shows: [header row, first column].
const frozen = () => page.evaluate(() => window.__sheet.tools.freeze.map((it) => it.on));
// The table's header row, as its Markdown has it.
const headerLine = async () => (await md()).split("\n").find((line) => line.startsWith("| Task"));
const piece = (c) => page.locator(`.sheet-strip .sheet-column:nth-of-type(${c}) .sheet-piece`);
const edge = (c) => page.locator(`.sheet-strip .sheet-column:nth-of-type(${c}) .sheet-edge`);

/* ---------- Opening a table as a sheet ---------- */

await open();
step("the note opens as a note", !(await shown()));
await cell(3, 2, ROWS).first().hover();
await sleep(250);
step("a table under the pointer has a button that opens it as a sheet", await page.locator(".table-open").isVisible());
same(
  "the button says where the sheet will be: a tab of its own",
  [await page.locator(".table-open").getAttribute("aria-label"), (await page.locator(".table-open").getAttribute("title")).startsWith("Open as a sheet in a new tab (")],
  ["Open as a sheet in a new tab", true],
);
await page.locator(".table-open").click();
await sleep(400);
step("the button shows the table as a sheet", await shown());
same("the host hears which table, where it sits and how big it is", await facts(), "Tasks: 40 rows · 12 columns");
step(
  "nothing of the note but the table is on the page",
  await page.evaluate(() => [...document.querySelectorAll(".milkdown .ProseMirror > *")].every((el) => el.classList.contains("dk-sheet") || el.getClientRects().length === 0)),
);
same("the cell the pointer was last over is not selected: the first under the header is", await selected(), [[2, 1]]);
await page.screenshot({ path: SHOTS + "sheet-opened.png" });

/* ---------- Layout ---------- */

const geometry = await page.evaluate((rows) => {
  const all = [...document.querySelectorAll(rows)];
  const heights = new Set(all.slice(0, 30).map((tr) => Math.round(tr.getBoundingClientRect().height)));
  const first = all[1].children[0].getBoundingClientRect();
  return {
    heights: [...heights],
    font: getComputedStyle(all[1].children[0]).fontSize,
    gutter: Math.round(first.left - document.querySelector(".editor-wrap").getBoundingClientRect().left),
    numbers: document.querySelectorAll(".sheet-number").length,
    pieces: document.querySelectorAll(".sheet-piece").length,
  };
}, SHEET);
same("every row is one line high, in the sheet's own text size", [geometry.heights, geometry.font], [[25], "13px"]);
same("the row numbers take the left edge and the strip has a piece a column", [geometry.gutter, geometry.pieces], [40, 12]);
step("only the rows in view have their numbers made", geometry.numbers > 20 && geometry.numbers < 60, `${geometry.numbers} numbers`);

// What is where once the sheet is scrolled 260 across and 420 down.
const scrolled = async () => {
  await scrollTo(260, 420);
  return page.evaluate((rows) => {
    const all = [...document.querySelectorAll(rows)];
    const wrap = document.querySelector(".editor-wrap").getBoundingClientRect();
    const strip = document.querySelector(".sheet-strip").getBoundingClientRect();
    const head = all[0].getBoundingClientRect();
    // The first row in view under whatever stays at the top.
    const firstInView = all.find((tr, i) => i > 0 && tr.getBoundingClientRect().bottom > Math.max(head.bottom, strip.bottom) + 2);
    const cellLeft = firstInView.children[0].getBoundingClientRect().left;
    const shownNumbers = [...document.querySelectorAll(".sheet-number")].map((el) => Number(el.textContent));
    // What is on top where one thing passes under another: the corner cell,
    // the header row past it, and the first cell of a row in view.
    const top = (x, y) => document.elementFromPoint(x, y)?.closest("td, th");
    const corner = all[0].children[0].getBoundingClientRect();
    const below = all[all.indexOf(firstInView) + 2];
    return {
      over: [
        top(corner.left + 10, corner.top + 10) === all[0].children[0],
        top(corner.right + 60, corner.top + 10)?.parentElement === all[0],
        top(cellLeft + 10, below.getBoundingClientRect().top + 10) === below.children[0],
      ],
      contain: getComputedStyle(below).contain,
      strip: Math.round(strip.top - wrap.top),
      head: Math.round(head.top - strip.bottom),
      firstColumn: Math.round(cellLeft - wrap.left),
      firstPiece: Math.round(document.querySelector(".sheet-column").getBoundingClientRect().left - wrap.left),
      // How far the corner over the row numbers reaches under the strip.
      corner: Math.round(document.querySelector(".sheet-corner").getBoundingClientRect().bottom - strip.bottom),
      row: all.indexOf(firstInView),
      numbered: shownNumbers.includes(all.indexOf(firstInView)),
      classes: document.querySelector(".milkdown").className,
    };
  }, SHEET);
};

// A table that says nothing of it keeps neither in view: its header row
// and its first column go with the rest, and the frame stays.
same("at the top, the header row has a grip of its own with the row numbers, and no number", await page.locator('.sheet-number[aria-label="Header row menu"]').allTextContents(), [""]);
same("nothing is kept in view until the table says so", await frozen(), [false, false]);
const loose = await scrolled();
same("scrolled: the strip stays at the top, and the header row and the first column go with the rows", [loose.strip, loose.head, loose.firstColumn, loose.firstPiece], [0, -420, -220, -220]);
same("scrolled: the corner over the row numbers is the strip's, no header row under it", loose.corner, 0);
// (A row that is one costs Chromium two layers under a stuck first cell.)
same("scrolled: a row in view is not a piece of the page painted by itself", loose.contain, "none");
step("scrolled: the rows in view are the ones numbered", loose.row > 10 && loose.numbered, JSON.stringify(loose));
step("scrolled: the frame says which way there is more", /is-scrolled-down/.test(loose.classes) && /is-scrolled-right/.test(loose.classes), loose.classes);
await page.screenshot({ path: SHOTS + "sheet-scrolled.png" });
await scrollTo(0, 0);

// Freeze in the bar: the table says so in its own Markdown, and its sheet
// keeps the header row and the first column in view.
const plain = await headerLine();
await tool("freeze-header");
await tool("freeze-column");
same("Freeze, both: the table says so in its header row", (await headerLine()).split(" | ")[0], "| Task <!-- freeze: header --> <!-- freeze: column -->");
same("and the bar is told both are on", await frozen(), [true, true]);
same("frozen: the header row has no grip among the row numbers", await page.locator('.sheet-number[aria-label="Header row menu"]').count(), 0);
const stuck = await scrolled();
same("frozen, scrolled: the strip and the header row stay at the top", [stuck.strip, stuck.head], [0, 0]);
same("frozen, scrolled: the first column and its piece of the strip stay beside the row numbers", [stuck.firstColumn, stuck.firstPiece], [40, 40]);
same("frozen, scrolled: the header row lies over the rows that pass under it, its first cell over theirs, and a row's first cell over its others", stuck.over, [true, true, true]);
same("frozen, scrolled: the corner reaches down the header row", stuck.corner, 25);
same("frozen, scrolled: a row in view is not a piece of the page painted by itself", stuck.contain, "none");
step("frozen, scrolled: the rows in view are the ones numbered", stuck.row > 10 && stuck.numbered, JSON.stringify(stuck));
await page.screenshot({ path: SHOTS + "sheet-scrolled-frozen.png" });
await scrollTo(0, 0);
await tool("freeze-header");
same("the header row let go alone: the table says the first column only", (await headerLine()).split(" | ")[0], "| Task <!-- freeze: column -->");
const half = await scrolled();
same("scrolled then: the first column stays and the header row goes", [half.firstColumn, half.firstPiece, half.head, half.corner], [40, 40, -420, 0]);
await scrollTo(0, 0);
await tool("freeze-column");
same("both let go: the table's Markdown is as it was", await headerLine(), plain);

/* ---------- The pointer ---------- */

await click(4, 3);
same("a click selects the cell", await selected(), [[4, 3]]);
same("and puts no caret in it", await openCell(), { at: [4, 3], typing: false });
step("the row's number and the column's piece are lit", (await number(3).getAttribute("class")).includes("is-on") && (await piece(3).getAttribute("class")).includes("is-on"));
await page.keyboard.type("Zed");
same("typing replaces what the cell held", await text(4, 3), "Zed");
same("and the cell is now typed in", await openCell(), { at: [4, 3], typing: true });

await page.keyboard.press("Enter");
await sleep(120);
same("Return leaves the cell for the one below, selected", [await selected(), await openCell()], [[[5, 3]], { at: [5, 3], typing: false }]);
await page.keyboard.press("Enter");
await page.keyboard.type("!");
same("Return on a selected cell puts the caret at the end of its text", await text(5, 3), "Done!");
await page.keyboard.press("Escape");
await sleep(120);
same("Esc leaves the cell selected", [await selected(), (await openCell()).typing], [[[5, 3]], false]);
await page.keyboard.press("Tab");
await sleep(120);
same("Tab selects the next cell", await selected(), [[5, 4]]);
await page.keyboard.press("Shift+Tab");
await page.keyboard.press("Shift+Tab");
await sleep(120);
same("Shift+Tab the one before", await selected(), [[5, 2]]);
await page.keyboard.press("F2");
await page.keyboard.type("?");
same("F2 puts the caret in, as Return does", await text(5, 2), "Sam?");
await page.keyboard.press("ArrowRight");
await sleep(120);
same("an arrow with no more text to cross selects the cell that way", [await selected(), (await openCell()).typing], [[[5, 3]], false]);

const at = await center(cell(7, 1));
await page.mouse.dblclick(at.x, at.y);
await sleep(150);
await page.keyboard.type("x");
step("a double-click puts a caret where it falls, and keeps the text", (await text(7, 1)).length === "Task number 6".length + 1, await text(7, 1));
await page.keyboard.press("Escape");

// Arrows stop at the table's edge.
await click(2, 1);
await page.keyboard.press("ArrowLeft");
await page.keyboard.press("ArrowUp");
await page.keyboard.press("ArrowUp");
await sleep(120);
same("arrows stop at the top and the left", await selected(), [[1, 1]]);
const before = await md();
await page.keyboard.press(`${MOD}+Enter`);
await sleep(150);
step("the key that leaves a table does nothing in a sheet", (await md()) === before && (await shown()));
await page.keyboard.press(`${MOD}+a`);
await page.keyboard.press(`${MOD}+a`);
await page.keyboard.press(`${MOD}+a`);
await sleep(200);
step("Select All stays on every cell of the table", (await selected()).length === 41 * 12 && (await shown()), `${(await selected()).length} cells`);

// Dragging and Shift.
await click(3, 4);
const from = await center(cell(3, 4));
const to = await center(cell(8, 4));
await page.mouse.move(from.x, from.y);
await page.mouse.down();
await page.mouse.move(from.x, from.y + 30, { steps: 3 });
await page.mouse.move(to.x, to.y, { steps: 6 });
await page.mouse.up();
await sleep(200);
same("a drag selects the cells it crosses", (await selected()).length, 6);
same("the bar counts them and sums the numbers", await summary(), "Count 6 · Sum 21 · Average 3.5");
await click(8, 5, { shift: true });
same("Shift+click selects from where the selection started", (await selected()).length, 12);
await page.keyboard.press("Shift+ArrowDown");
await sleep(120);
same("Shift+arrow one row further", (await selected()).length, 14);

/* ---------- The frame ---------- */

await number(4).click();
await sleep(150);
step("a click on a row's number selects the row", (await selected()).length === 12 && (await number(4).getAttribute("class")).includes("is-selected"));
await number(4).click();
await sleep(200);
step("a second click opens the row's menu", (await page.locator("text=Insert above").count()) > 0);
await page.locator("text=Insert below").click();
await sleep(250);
same("and its entries work on the row", [await rowCount(), await text(6, 1)], [42, ""]);
await page.keyboard.press(`${MOD}+z`);
await sleep(250);
same("one undo takes the row back out", await rowCount(), 41);

await piece(4).click();
await sleep(150);
step("a click on a piece of the strip selects the column", (await selected()).length === 41 && (await piece(4).getAttribute("class")).includes("is-selected"));
await piece(4).click({ button: "right" });
await sleep(200);
step("a right-click opens the column's menu", (await page.locator("text=Sort A to Z").count()) > 0);
await closeMenu();
await page.locator(".sheet-corner").click();
await sleep(200);
same("the corner selects every cell", (await selected()).length, 41 * 12);

// Row 3 dragged under row 5 by its number.
await click(2, 1);
const grab = await center(number(3));
const drop = await center(number(5));
await page.mouse.move(grab.x, grab.y);
await page.mouse.down();
await page.mouse.move(grab.x, grab.y + 8, { steps: 2 });
await page.mouse.move(drop.x, drop.y + 9, { steps: 6 });
await page.mouse.up();
await sleep(300);
same("a row dragged by its number lands where it is dropped", [await text(4, 1), await text(5, 1), await text(6, 1)], ["Task number 4", "Task number 5", "Task number 3"]);
await page.keyboard.press(`${MOD}+z`);
await sleep(250);

// A column's edge.
const was = await widths();
const handle = await center(edge(2));
await page.mouse.move(handle.x, handle.y);
await page.mouse.down();
await page.mouse.move(handle.x + 20, handle.y, { steps: 4 });
const live = await widths();
await page.mouse.up();
await sleep(250);
const now = await widths();
same("dragging a column's edge resizes it as it is dragged, and keeps it", [live[1], now[1], now[0]], [was[1] + 20, was[1] + 20, was[0]]);
step(
  "the width is the table's: the note's width for it, at the note's text size",
  (await page.evaluate((rows) => document.querySelector(`${rows}:nth-child(2) > :nth-child(2)`).getAttribute("data-colwidth"), ROWS)) === String(Math.round((was[1] + 20) / (13 / 16))),
);
await edge(5).dblclick();
await sleep(300);
step("a double-click on an edge fits the column to what it holds", (await widths())[4] === 420, `${(await widths())[4]}`);
await page.locator("#fit").click();
await sleep(300);
const fittedAll = await page.evaluate((rows) => [...document.querySelector(`${rows}:nth-child(1)`).children].every((el) => el.hasAttribute("data-colwidth")), ROWS);
step("Fit columns gives every column a width", fittedAll);
await page.keyboard.press(`${MOD}+z`);
await sleep(250);
const afterUndo = await page.evaluate((rows) => [...document.querySelector(`${rows}:nth-child(1)`).children].filter((el) => el.hasAttribute("data-colwidth")).length, ROWS);
same("and is one step to undo", afterUndo, 2);

/* ---------- A long cell, and Wrap ---------- */

await click(4, 5);
const long = await page.evaluate((rows) => {
  const el = document.querySelector(`${rows} > .dk-sheet-open`);
  const row = el.parentElement.getBoundingClientRect();
  const next = el.parentElement.nextElementSibling.getBoundingClientRect();
  return { cell: Math.round(el.getBoundingClientRect().height), row: Math.round(row.height), nextTop: Math.round(next.top - row.top) };
}, ROWS);
step("the selected cell shows all it holds, over the rows under it, and no row moves", long.cell > 40 && long.row === 25 && long.nextTop === 25, JSON.stringify(long));
await page.screenshot({ path: SHOTS + "sheet-long-cell.png" });
// With the first column frozen: scrolled sideways until it lies partly
// under that column, it hangs over the cells of the row under it and under
// that row's first cell. (In a narrower window: this one shows nearly all
// of the sheet.)
await tool("freeze-column");
await page.setViewportSize({ width: 760, height: 800 });
await sleep(300);
const hangs = await (async () => {
  const far = await page.evaluate((rows) => {
    const el = document.querySelector(`${rows} > .dk-sheet-open`);
    return el.getBoundingClientRect().left - el.parentElement.firstElementChild.getBoundingClientRect().right;
  }, ROWS);
  await page.evaluate((by) => document.querySelector(".editor-wrap").scrollBy(by, 0), far + 30);
  await sleep(250);
  return page.evaluate((rows) => {
    const el = document.querySelector(`${rows} > .dk-sheet-open`);
    const under = el.parentElement.nextElementSibling;
    const edge = under.firstElementChild.getBoundingClientRect().right;
    const y = under.getBoundingClientRect().top + 12;
    return {
      under: Math.round(edge - el.getBoundingClientRect().left),
      hangs: el.getBoundingClientRect().bottom > y,
      first: under.firstElementChild.contains(document.elementFromPoint(edge - 6, y)),
      cell: el.contains(document.elementFromPoint(edge + 6, y)),
    };
  }, ROWS);
})();
same("scrolled under a frozen first column, it hangs under the first cell of the row below and over that row's other cells", hangs, { under: 30, hangs: true, first: true, cell: true });
await page.setViewportSize({ width: 1280, height: 800 });
await sleep(300);
// Scrolled sideways until it lies partly under the first column, the cell is
// cut off there: the first column stays whole, and is still what a click finds.
const cutOff = () =>
  page.evaluate((rows) => {
    const el = document.querySelector(`${rows} > .dk-sheet-open`);
    const first = el.parentElement.firstElementChild;
    const edge = first.getBoundingClientRect().right;
    const at = el.getBoundingClientRect();
    return {
      under: Math.round(edge - at.left),
      said: Math.round(parseFloat(el.style.getPropertyValue("--dk-sheet-under")) || 0),
      first: first.contains(document.elementFromPoint(edge - 6, at.top + 12)),
      cell: el.contains(document.elementFromPoint(edge + 6, at.top + 12)),
    };
  }, ROWS);
await scrollTo(0, 0);
await click(4, 2);
const clear = await cutOff();
await page.evaluate((by) => document.querySelector(".editor-wrap").scrollBy(by, 0), 30 - clear.under);
await sleep(250);
same("scrolled under a frozen first column, the selected cell is cut off at its edge", await cutOff(), { under: 30, said: 30, first: true, cell: true });
await scrollTo(0, 0);
same("and is whole again once it is clear of it", [(await cutOff()).said, clear.said], [0, 0]);
// Under a first column that goes with the rest, nothing is cut off.
await tool("freeze-column");
await click(4, 2);
await page.evaluate(() => document.querySelector(".editor-wrap").scrollBy(60, 0));
await sleep(250);
same("no first column kept in view: the selected cell is cut off at nothing", (await cutOff()).said, 0);
await scrollTo(0, 0);
await click(2, 2);
await page.locator("#wrap").click();
await sleep(300);
const wrapped = await page.evaluate((rows) => [...document.querySelectorAll(rows)].slice(1, 6).map((tr) => Math.round(tr.getBoundingClientRect().height)), SHEET);
step("Wrap lets a row grow to show all its cells hold", wrapped[2] > 40 && wrapped[0] === 25, JSON.stringify(wrapped));
step(
  "and the row's number grows with it",
  await page.evaluate((rows) => {
    const tr = document.querySelectorAll(rows)[3].getBoundingClientRect();
    const n = [...document.querySelectorAll(".sheet-number")].find((el) => el.textContent === "3").getBoundingClientRect();
    return Math.abs(tr.top - n.top) < 1 && Math.abs(tr.height - n.height) < 1;
  }, SHEET),
);
await page.screenshot({ path: SHOTS + "sheet-wrap.png" });
await page.locator("#wrap").click();
await sleep(300);
same("Wrap off: one line a row again", await page.evaluate((rows) => Math.round(document.querySelectorAll(rows)[3].getBoundingClientRect().height), SHEET), 25);
step("Wrap writes nothing into the note", !(await md()).includes("wrap"));

/* ---------- Back to the note, and in again ---------- */

await click(30, 3);
await page.keyboard.press(`${MOD}+Alt+Enter`);
await sleep(400);
step("the sheet's key goes back to the note", !(await shown()));
const back = await page.evaluate((rows) => {
  const el = document.querySelector(`${rows} > .selectedCell`);
  const wrap = document.querySelector(".editor-wrap").getBoundingClientRect();
  const at = el?.getBoundingClientRect();
  return { cell: el ? el.textContent : null, inView: !!at && at.top >= wrap.top && at.bottom <= wrap.bottom, title: !!document.querySelector(".milkdown h1")?.getClientRects().length };
}, ROWS);
same("to the table, on the cell that was selected, in view, with the note around it", back, { cell: "Done", inView: true, title: true });
await page.keyboard.press("Enter");
await page.keyboard.press(`${MOD}+Alt+Enter`);
await sleep(400);
same("the same key in the note opens the sheet on the caret's cell", [await shown(), await selected()], [true, [[30, 3]]]);

// The note is left where it was: its own selection and scroll.
await page.locator("#to-note").click();
await sleep(300);
await page.evaluate(() => document.querySelector(".editor-wrap").scrollTo(0, 0));
await page.locator(".milkdown .ProseMirror > p", { hasText: "Everything that has" }).click();
await page.keyboard.press(LINE_START);
for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
await sleep(150);
await page.locator("[data-sheet=s1]").click();
await sleep(300);
step("from a caret outside the table the sheet opens where it was left", (await shown()) && JSON.stringify(await selected()) === "[[30,3]]", JSON.stringify(await selected()));
await page.locator("#to-note").click();
await sleep(300);
await page.keyboard.type("X");
step("back in the note the caret is where the note was left", (await md()).includes("EveryXthing that has"));
await page.keyboard.press(`${MOD}+z`);

/* ---------- The table changes under the sheet ---------- */

await page.locator("[data-sheet=s1]").click();
await sleep(300);
await click(1, 2);
await page.keyboard.type("Who");
await page.keyboard.press("Escape");
await sleep(300);
const renamed = await page.evaluate(() => window.__sheet);
step(
  "a header changed in the sheet: still its table, known by its new header",
  renamed.report.sheets[0].found && renamed.open[0].table.signature.includes("Who") && (await facts()).startsWith("Tasks: 40 rows"),
  JSON.stringify(renamed.open[0].table),
);
await click(3, 3, { button: "right" });
await sleep(200);
await page.locator("text=Delete table").click();
await sleep(300);
same("the table deleted: the host hears it is gone", await facts(), "gone");
step("and the page shows nothing of the note in its place", await page.evaluate(() => [...document.querySelectorAll(".milkdown .ProseMirror > *")].every((el) => el.getClientRects().length === 0)));
await page.keyboard.press(`${MOD}+z`);
await sleep(400);
step("undo brings the table back, and the sheet shows it again", (await facts()).startsWith("Tasks: 40 rows") && (await rowCount()) === 41);

// Return and Tab at the table's end go on to the spare cells under it, and
// add no row: what is typed there does.
await click(41, 12);
await page.keyboard.press("Tab");
await sleep(200);
same("Tab from the last cell goes to the first cell under the table, a spare one, and adds no row", [await rowCount(), await selected(), await spare()], [41, [], [42, 1]]);
await page.keyboard.type("Last");
await sleep(200);
same("what is typed there is typed in a new row of the table", [await rowCount(), await openCell(), await text(42, 1)], [42, { at: [42, 1], typing: true }, "Last"]);
await page.keyboard.press("Enter");
await sleep(200);
same("Return in the last row goes on to the spare cell under it, and adds no row", [await rowCount(), await selected(), await spare()], [42, [], [43, 1]]);
same("the host hears the table grow", await facts(), "Tasks: 41 rows · 12 columns");

/* ---------- Two sheets of one note ---------- */

await page.locator("#to-note").click();
await sleep(300);
await page.evaluate(() => document.querySelector(".editor-wrap").scrollTo(0, 1e6));
await sleep(200);
const people = page.locator(`.milkdown .dk-table`).nth(1).locator("tbody tr:nth-child(2) > :nth-child(1)");
await people.click();
await page.keyboard.press(`${MOD}+Alt+Enter`);
await sleep(400);
same("another table of the note opens as a sheet of its own", [await shown(), await facts()], [true, "People: 2 rows · 2 columns"]);
await page.locator("[data-sheet=s1]").click();
await sleep(300);
same("and the first is still where it was left, on its spare cell", [await facts(), await selected(), await spare()], ["Tasks: 41 rows · 12 columns", [], [43, 1]]);

/* ---------- The cell's menu ---------- */

await open();
await page.locator(".milkdown .dk-table").first().locator("tbody tr:nth-child(3) > :nth-child(2)").click({ button: "right" });
await sleep(200);
step("the cell's menu in the note offers the table as a sheet", (await page.locator("text=Open as a sheet").count()) > 0);
await page.locator("text=Open as a sheet").click();
await sleep(400);
same("and opens it on that cell", [await shown(), await selected()], [true, [[3, 2]]]);
await click(4, 2, { button: "right" });
await sleep(200);
await page.locator("text=Show in the note").click();
await sleep(400);
step("in a sheet the same entry goes back to the table in the note", !(await shown()));

/* ---------- A link in a cell ---------- */

await open("open=1", "# Links\n\n| Name | Site |\n| --- | --- |\n| Ada | [Example](https://example.com/a) |\n| Grace | plain |\n");
const opened = () => page.evaluate(() => window.__opened);
await page.locator(".milkdown .dk-sheet a[href]").click();
await sleep(200);
same("a click on a link in a cell selects the cell, and follows nothing", [await selected(), await opened()], [[[2, 2]], []]);
await page.locator(".milkdown .dk-sheet a[href]").click({ modifiers: [MOD] });
await sleep(200);
same("with the key that opens a link in a tab of its own, it is followed", await opened(), [{ href: "https://example.com/a", newTab: true }]);
same("and the cell stays selected", await selected(), [[2, 2]]);

/* ---------- A table inside a quote ---------- */

await open("open=1", "# Quoted\n\n> Before.\n>\n> | A | B |\n> | --- | --- |\n> | 1 | 2 |\n>\n> After.\n\nBelow.\n");
const quoted = await page.evaluate((rows) => {
  const wrap = document.querySelector(".editor-wrap").getBoundingClientRect();
  const first = document.querySelector(`${rows}:nth-child(1) > :nth-child(1)`).getBoundingClientRect();
  return {
    left: Math.round(first.left - wrap.left),
    top: Math.round(first.top - wrap.top),
    others: [...document.querySelectorAll(".milkdown .ProseMirror p")].filter((p) => !p.closest("table") && p.getClientRects().length > 0).length,
  };
}, SHEET);
same("a table inside a quote is a sheet like any other: nothing of the quote around it", quoted, { left: 40, top: 14, others: 0 });

/* ---------- Spare cells ---------- */

const SMALL = `## Tasks

| Task | Owner | Status |
| --- | --- | --- |
| Billing migration | Priya | At risk |
| Help centre articles | Sam | Done |
| Pricing page | Maya | Drafting |
| Launch email | Jonas | In review |
`;
await open("open=1", SMALL);
const small = await md();
const pane = await page.evaluate(() => {
  const wrap = document.querySelector(".editor-wrap");
  const at = wrap.getBoundingClientRect();
  return { right: at.left + wrap.clientWidth, bottom: at.top + wrap.clientHeight, width: wrap.clientWidth, height: wrap.clientHeight, wide: wrap.scrollWidth, tall: wrap.scrollHeight };
});
const g = await grid();
step(
  "spare cells: the grid goes on past a small table, past the pane's right edge and its foot, and the pane scrolls both ways",
  g.under.bottom > pane.bottom && g.more.right > pane.right && pane.wide > pane.width && pane.tall > pane.height,
  JSON.stringify({ under: g.under, more: g.more, pane }),
);
step(
  "spare cells: thirty rows and twenty columns of them at least, and enough to fill the pane from the table's last row",
  g.numbers.length >= 30 && g.numbers.length >= pane.height / g.high && g.more.width / g.wide >= 20 && g.more.width >= pane.width,
  JSON.stringify({ rows: g.numbers.length, columns: g.more.width / g.wide }),
);
same("spare cells: their rows are numbered on from the table's", [g.numbers[0], g.numbers[1], g.numbers[g.numbers.length - 1]], ["5", "6", String(4 + g.numbers.length)]);
step("spare cells: a small table says nothing of more columns to the right", !(await page.evaluate(() => document.querySelector(".milkdown").classList.contains("has-more-right"))));
await cell(3, 2).hover();
await sleep(250);
step("spare cells: a sheet has no bars to add a row or a column", (await page.locator(".table-add:visible").count()) === 0);

await clickSpare(7, 2);
same("spare cells: a click under the table selects the spare cell there", [await spare(), await selected()], [[7, 2], []]);
step("and changes nothing in the note", (await md()) === small && (await facts()) === "Tasks: 4 rows · 3 columns");
same(
  "its row's number and its column's piece are lit",
  [await page.evaluate(() => [...document.querySelectorAll(".sheet-spare-number.is-on")].map((el) => el.textContent)), (await piece(2).getAttribute("class")).includes("is-on")],
  [["6"], true],
);
await page.screenshot({ path: SHOTS + "sheet-spare.png" });
for (const key of ["Backspace", "Delete", `${MOD}+Backspace`, "Alt+Delete", `${MOD}+Enter`, `${MOD}+b`, "F2", "Enter"]) await page.keyboard.press(key);
await sleep(150);
step(
  "the keys that delete, with or without another held, and the ones that format do nothing there, and Return goes down: the table is as it was",
  (await md()) === small && JSON.stringify(await spare()) === "[8,2]" && (await selected()).length === 0,
  JSON.stringify([await spare(), await selected()]),
);
await page.keyboard.press("ArrowUp");
await page.keyboard.type("Hello");
await sleep(200);
same("what is typed in a spare cell is typed in the table, grown to hold that cell", [await rowCount(), await openCell(), await text(7, 2), await spare()], [7, { at: [7, 2], typing: true }, "Hello", null]);
step(
  "the note has the new rows, empty but for what was typed",
  (await md()).includes("| Launch email         | Jonas | In review |\n|                      |       |           |\n|                      | Hello |           |\n"),
  await md(),
);
same("the host hears the table grow", await facts(), "Tasks: 6 rows · 3 columns");
await page.keyboard.press(`${MOD}+z`);
await sleep(300);
same("one undo takes back what was typed and the rows made for it, and the spare cell is selected again", [(await md()) === small, await rowCount(), await spare()], [true, 5, [7, 2]]);

await clickSpare(3, 5);
same("a click beside a row selects the spare cell there", [await spare(), await selected()], [[3, 5], []]);
same("its row's number is lit", (await number(2).getAttribute("class")).includes("is-on"), true);
const there = await spareAt(3, 5);
await page.keyboard.type("Late");
await sleep(200);
const made = await cell(3, 5).boundingBox();
step(
  "the cell typed in is where the spare cell was, and as wide: nothing moved under the typing",
  Math.abs(made.x + made.width / 2 - there.x) <= 1 && Math.abs(made.y + made.height / 2 - there.y) <= 1 && Math.abs(made.width - (await grid()).wide) <= 1,
  JSON.stringify({ made, there }),
);
same("what is typed beside the table is typed in a new column, the ones up to it empty", [await page.evaluate((rows) => document.querySelector(rows).children.length, SHEET), await text(3, 5), await facts()], [5, "Late", "Tasks: 4 rows · 5 columns"]);
same("the sheet has a width for each new column, and a strip of spare rows under it", [(await widths()).length, (await grid()).columns.length], [5, 5]);
await page.keyboard.press(`${MOD}+z`);
await sleep(300);
step("and one undo takes them back", (await md()) === small && JSON.stringify(await spare()) === "[3,5]");

await click(5, 3);
const walk = [];
for (const key of ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"]) {
  await page.keyboard.press(key);
  await sleep(80);
  walk.push((await spare()) ?? (await selected()));
}
same("the arrows walk from the table's last cell to its spare cells and back", walk, [[6, 3], [6, 4], [5, 4], [[5, 3]]]);
await page.keyboard.press("Enter");
await page.keyboard.press("Enter");
await sleep(150);
same("Return twice in the last row: typing in the cell, then the spare cell under it", await spare(), [6, 3]);
await page.keyboard.press(`${MOD}+a`);
await sleep(150);
same("from a spare cell, every cell of the table is selected with one key", (await selected()).length, 15);
step("and nothing the keys did added a row or a column", (await md()) === small);

await clickSpare(6, 1);
await page.keyboard.type("Docs");
await page.keyboard.press("Tab");
await page.keyboard.type("Ana");
await page.keyboard.press("Tab");
await page.keyboard.type("Todo");
await page.keyboard.press("Tab");
await sleep(200);
same("a row typed under the table with Tab between its cells is one new row, and Tab from its last cell is on the next spare row", [await rowCount(), await spare()], [6, [7, 1]]);
step("the note has that row", (await md()).includes("| Docs                 | Ana   | Todo      |\n"), await md());

for (const [r, c] of [[9, 2], [3, 5]]) {
  const at = await spareAt(r, c);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await sleep(200);
  const labels = await menuLabels();
  step(
    `a right-click on a spare cell ${r > 6 ? "under the table" : "beside a row"} selects it, and its menu is Paste alone`,
    JSON.stringify(await spare()) === JSON.stringify([r, c]) && labels.length === 1 && labels[0].startsWith("Paste"),
    JSON.stringify([await spare(), labels]),
  );
  await closeMenu();
}
await clickSpare(8, 4);
await paste("a\tb\nc\td");
same("cells pasted in a spare cell fill from there, the table grown to hold them", [await rowCount(), await text(8, 4), await text(9, 5), await facts()], [9, "a", "d", "Tasks: 8 rows · 5 columns"]);

// The last spare row is in view when the arrows reach it, and they stop
// there. (This table keeps its header row in view.)
await open("open=1", SMALL.replace("| Task |", "| Task <!-- freeze: header --> |"));
const kept = await md();
await clickSpare(6, 2);
const last = 5 + (await grid()).numbers.length;
for (let i = 0; i < last + 3; i++) await page.keyboard.press("ArrowDown");
await sleep(300);
const foot = await page.evaluate(() => {
  const wrap = document.querySelector(".editor-wrap").getBoundingClientRect();
  const on = document.querySelector(".sheet-spare .sheet-spare-on").getBoundingClientRect();
  return { inView: on.top >= wrap.top && on.bottom <= wrap.bottom + 1, on: on.toJSON(), wrap: wrap.toJSON() };
});
same("the arrows stop at the grid's last row, which the sheet has scrolled to", [await spare(), foot.inView], [[last, 2], true]);
step(
  "and a frozen header row is still in view there, over the spare rows",
  await page.evaluate((rows) => {
    const head = document.querySelector(`${rows} > :nth-child(2)`);
    const at = head.getBoundingClientRect();
    const strip = document.querySelector(".sheet-strip").getBoundingClientRect();
    return Math.abs(at.top - strip.bottom) <= 1 && document.elementFromPoint(at.left + 10, at.top + 10)?.closest("th") === head && document.querySelector(".editor-wrap").scrollTop > 100;
  }, SHEET),
);
for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
await sleep(300);
const side = await page.evaluate(() => {
  const wrap = document.querySelector(".editor-wrap").getBoundingClientRect();
  const on = document.querySelector(".sheet-spare .sheet-spare-on").getBoundingClientRect();
  return on.left >= wrap.left && on.right <= wrap.right + 1;
});
same("and at its last column, scrolled to as well", [await spare(), side], [[last, 3 + Math.round((await grid()).more.width / (await grid()).wide)], true]);
step("walking the grid to its corner changed nothing", (await md()) === kept);

// Rows that wrap: the spare stretch beside a row is as tall as the row.
await open("open=1", SMALL.replace("Billing migration", "Billing migration ".repeat(12).trim()));
await page.locator("#wrap").click();
await sleep(300);
const stretch = await page.evaluate((rows) => {
  const tr = document.querySelectorAll(rows)[1];
  return { row: tr.getBoundingClientRect().height, spare: parseFloat(getComputedStyle(tr, "::after").height), high: parseFloat(getComputedStyle(document.querySelector(".milkdown")).getPropertyValue("--dk-sheet-row")) };
}, SHEET);
step("with Wrap, the spare cells beside a row are as tall as the row", stretch.row > stretch.high * 2 && Math.abs(stretch.spare - stretch.row) <= 1, JSON.stringify(stretch));
await clickSpare(2, 4);
same("and one of them is selected in its row", await spare(), [2, 4]);

// From a spare cell back to the note: the cell of the table nearest it.
await open("open=1", SMALL);
await clickSpare(8, 2);
await page.keyboard.press(`${MOD}+Alt+Enter`);
await sleep(400);
same("the key back to the note, from a spare cell: the note, at the table's cell nearest it", [await shown(), await selected()], [false, [[5, 2]]]);

// What every reader makes of a table's markers (table-colour-fixture.json):
// here, what its sheet keeps in view.
for (const one of JSON.parse(readFileSync(new URL("./table-colour-fixture.json", import.meta.url), "utf8")).cases) {
  if (!one.frozen) continue;
  await open("open=1", `# Fixture\n\n${one.markdown}\n`);
  same(`the fixture, ${one.name}: what its sheet keeps in view`, await frozen(), [one.frozen.includes("header"), one.frozen.includes("column")]);
}

/* ---------- A sheet that cannot be changed ---------- */

await open("open=1&ro=1");
const readOnly = await md();
await click(3, 2);
same("read-only: a click still selects", await selected(), [[3, 2]]);
await page.keyboard.press("ArrowDown");
await page.keyboard.press("Shift+ArrowRight");
await sleep(150);
same("read-only: the arrows walk the cells, and Shift takes more", await selected(), [[4, 2], [4, 3]]);
await page.evaluate(() => {
  window.__copied = null;
  document.addEventListener("copy", (e) => (window.__copied = e.clipboardData.getData("text/plain")), { once: true });
});
await page.keyboard.press(`${MOD}+c`);
await sleep(150);
step("read-only: Copy takes the cells selected", /Priya.*At risk/.test((await page.evaluate(() => window.__copied)) ?? ""), await page.evaluate(() => window.__copied));
await page.keyboard.press("Tab");
await sleep(120);
same("read-only: Tab goes to the cell after the last one selected", await selected(), [[4, 4]]);
await click(3, 2);
await page.keyboard.type("Zed");
await page.keyboard.press("Enter");
await page.keyboard.press("F2");
await page.keyboard.type("Zed");
await number(3).click();
await number(3).click();
await sleep(200);
step("read-only: a row's number selects and opens no menu", (await selected()).length === 12 && (await page.locator("text=Insert above").count()) === 0);
step("read-only: nothing typed or pressed changes the note", (await md()) === readOnly);
step("read-only: no bars to add a row or a column", (await page.locator(".table-add:visible").count()) === 0);
await open("open=1&ro=1", SMALL);
const fixed = await md();
await clickSpare(7, 2);
await page.keyboard.type("Zed");
await clickSpare(3, 5);
await page.keyboard.type("Zed");
step("read-only: the spare cells are drawn, and none can be selected or typed in", (await grid()).numbers.length >= 30 && (await spare()) === null && (await md()) === fixed);

/* ---------- 12,000 cells ---------- */

await open("rows=1000&cols=12&open=1");
await sleep(800);
const near = await page.evaluate((rows) => {
  const all = [...document.querySelectorAll(rows)];
  const foot = document.querySelector(".editor-wrap").getBoundingClientRect().bottom;
  const kept = all.map((tr) => getComputedStyle(tr).contentVisibility === "visible");
  return { inView: all.findLastIndex((tr) => tr.getBoundingClientRect().top < foot), kept: kept.lastIndexOf(true), far: getComputedStyle(all[600]).contentVisibility };
}, SHEET);
step(
  "12,000 cells: the rows a pane's height past the ones in view are drawn before they come in",
  near.kept >= near.inView + 10 && near.kept <= near.inView * 2 + 10,
  JSON.stringify(near),
);
same("12,000 cells: a row far from view is left to the browser to skip", near.far, "auto");
// How long the page is busy after something is done to it: to the second
// frame after.
const busy = async (act) => {
  await page.evaluate(() => (window.__t0 = performance.now()));
  await act();
  return page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now() - window.__t0)))));
};
const quick = (name, ms, limit) => step(`12,000 cells: ${name} within ${limit} ms`, ms < limit, `${Math.round(ms)} ms`);
await click(5, 3);
await click(8, 2);
quick("a click on a cell", await busy(() => click(9, 3)), 250);
await page.keyboard.type("a");
const typed = [];
for (const letter of "bcdef") typed.push(await busy(() => page.keyboard.type(letter)));
quick("a letter typed", typed.sort((a, b) => a - b)[2], 120);
quick("Return", await busy(() => page.keyboard.press("Enter")), 200);
quick("an arrow", await busy(() => page.keyboard.press("ArrowDown")), 150);
quick("every cell selected", await busy(() => page.locator(".sheet-corner").click()), 600);
const marked = (await selected()).length;
step("12,000 cells: of a selection that big, only the cells near the rows in view are marked", marked > 12 * 30 && marked < 12 * 400, `${marked} marked`);
await scrollTo(0, 15000);
await sleep(300);
step(
  "12,000 cells: and the marks follow the rows in view",
  await page.evaluate((rows) => {
    const wrap = document.querySelector(".editor-wrap").getBoundingClientRect();
    const mid = document.elementFromPoint(wrap.left + 300, wrap.top + 400)?.closest("td");
    return !!mid && mid.classList.contains("selectedCell");
  }, ROWS),
);
// Every cell of the note's first table that holds something, counted from
// the note's text.
const noteLines = (await md()).split("\n");
const tableFrom = noteLines.findIndex((line) => line.startsWith("|"));
const tableTo = noteLines.findIndex((line, i) => i > tableFrom && !line.startsWith("|"));
const holding = noteLines
  .slice(tableFrom, tableTo)
  .filter((line) => !/^\|\s*:?-+/.test(line))
  .reduce((n, line) => n + line.slice(1, -1).split("|").filter((text) => text.trim() !== "").length, 0);
same("12,000 cells: the bar counts all of them all the same", (await summary()).split(" · ")[0], `Count ${holding}`);
const frames = await page.evaluate(
  () =>
    new Promise((done) => {
      const el = document.querySelector(".editor-wrap");
      const out = [];
      let last = performance.now();
      let n = 0;
      const tick = () => {
        const t = performance.now();
        out.push(t - last);
        last = t;
        el.scrollTop -= 200;
        if (++n < 40) requestAnimationFrame(tick);
        else done(out.slice(2).sort((a, b) => a - b));
      };
      requestAnimationFrame(tick);
    }),
);
quick("a frame of scrolling (the median of 38)", frames[19], 120);
await page.screenshot({ path: SHOTS + "sheet-12000.png" });

step("nothing that watches a size heard late, but as a sheet was left", late.every((since) => since < 100), JSON.stringify(late));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
