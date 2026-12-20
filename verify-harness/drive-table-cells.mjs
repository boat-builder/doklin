// Drives typing in a table, selecting its cells and the clipboard
// (src/tableCells.ts, src/tableClipboard.ts, src/tableMarkdown.ts) against
// the real Editor: every key, click and paste here must leave the table's
// shape and the note around it alone, unless it is one meant to change them.
// The last steps are the iPhone's editor (src/ios-editor/), which runs the
// same code. Needs the repo-root vite dev server (port 1420, or PORT).
// ENGINE=webkit runs it in the engine the apps have; the default is Chromium.
import { chromium, webkit } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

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
const watched = async (viewport) => {
  const opened = await browser.newPage({ viewport });
  opened.on("pageerror", (e) => {
    console.log("PAGEERROR:", e.message);
    step("no page error", false, e.message);
  });
  return opened;
};
let page = await watched({ width: 1180, height: 940 });

const ORIGIN = `http://localhost:${process.env.PORT ?? 1420}`;
const URL_BASE = `${ORIGIN}/verify-harness/table-cells.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROWS = ".milkdown .dk-table table tbody tr";
const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function open(doc, query = "") {
  await page.goto("about:blank");
  await page.goto(URL_BASE + query + (doc ? "#" + encodeURIComponent(doc) : ""));
  await page.waitForSelector(ROWS, { timeout: 20000 });
  await sleep(300);
}
// The editor reports its text a moment after the last change.
const md = async () => {
  await sleep(450);
  return page.evaluate(() => window.__md);
};
// The table as rows of cell texts, a line break in a cell shown as ⏎.
const grid = () =>
  page.evaluate((rows) => {
    const text = (cell) => {
      const copy = cell.cloneNode(true);
      copy.querySelectorAll(".ProseMirror-trailingBreak, .column-resize-handle").forEach((n) => n.remove());
      copy.querySelectorAll("br").forEach((br) => br.replaceWith("⏎"));
      return copy.textContent;
    };
    return [...document.querySelectorAll(rows)].map((tr) => [...tr.children].map(text));
  }, ROWS);
const START = [
  ["Name", "Role", "Location"],
  ["Ada", "Engineer", "London"],
  ["Grace", "Admiral", "Washington"],
];
const cell = (r, c) => page.locator(`${ROWS}:nth-child(${r}) > :nth-child(${c})`);
const center = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
// A caret at an offset of a cell's text, without a click.
const caret = (r, c, offset = "end") =>
  page.evaluate(
    ({ rows, r, c, offset }) => {
      const p = document.querySelector(`${rows}:nth-child(${r}) > :nth-child(${c}) p`);
      const text = p.firstChild && p.firstChild.nodeType === 3 ? p.firstChild : p;
      const at = offset === "end" ? (text.nodeType === 3 ? text.length : 0) : offset;
      const range = document.createRange();
      range.setStart(text, at);
      range.collapse(true);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.querySelector(".milkdown .ProseMirror").focus();
    },
    { rows: ROWS, r, c, offset },
  ).then(() => sleep(80));
const caretIn = (selector) =>
  page.evaluate((selector) => {
    const p = [...document.querySelectorAll(".milkdown .ProseMirror > p")].find((el) => el.textContent.includes(selector));
    const range = document.createRange();
    range.setStart(p.firstChild, p.firstChild.length);
    range.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.querySelector(".milkdown .ProseMirror").focus();
  }, selector).then(() => sleep(80));
const where = () =>
  page.evaluate(() => {
    const s = getSelection();
    const el = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement);
    const at = el && el.closest("td,th,p,h1");
    const inCell = el && el.closest("td,th");
    return {
      collapsed: s.isCollapsed,
      text: s.toString(),
      cell: inCell ? inCell.textContent : null,
      block: at ? at.textContent : null,
      cells: document.querySelectorAll(".milkdown .dk-table table .selectedCell").length,
      node: !!document.querySelector(".ProseMirror-selectednode"),
      focused: !!document.activeElement?.closest?.(".ProseMirror"),
      tables: document.querySelectorAll(".milkdown .dk-table table").length,
    };
  });
const key = async (k, n = 1) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(k);
    await sleep(50);
  }
};
const type = async (t) => {
  await page.keyboard.type(t, { delay: 15 });
  await sleep(80);
};
const clipboard = (kind, data = {}) =>
  page.evaluate(
    ({ kind, data }) => {
      const dt = new DataTransfer();
      for (const [k, v] of Object.entries(data)) dt.setData(k, v);
      const event = new ClipboardEvent(kind, { clipboardData: dt, bubbles: true, cancelable: true });
      document.querySelector(".milkdown .ProseMirror").dispatchEvent(event);
      return { html: dt.getData("text/html"), text: dt.getData("text/plain"), note: dt.getData("application/x-doklin-note") };
    },
    { kind, data },
  ).then(async (r) => {
    await sleep(120);
    return r;
  });
const drag = async (from, to) => {
  const a = await center(from);
  const b = await center(to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await sleep(120);
};

const SHEETS =
  `<meta charset='utf-8'><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style>` +
  `<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" data-sheets-root="1"><colgroup><col width="100"/><col width="100"/></colgroup><tbody>` +
  `<tr style="height:21px;"><td style="background-color:#fff2cc;">P1</td><td>P2</td></tr><tr style="height:21px;"><td>P3</td><td>P4</td></tr></tbody></table>`;

/* ---------- Typing in a cell ---------- */

await open();
await cell(2, 2).click();
let at = await where();
step("one click gives a caret, not a selected cell", at.collapsed && !at.node && at.cells === 0 && at.cell === "Engineer", JSON.stringify(at));
await type("X");
let g = await grid();
step("typing after one click adds to the cell", g[1][1].length === 9 && g[1][1].includes("X"), g[1][1]);

await open();
await cell(2, 2).click();
await key(`${MOD}+ArrowRight`);
await type("!");
same("Cmd+Right after one click stays in the cell", (await grid())[1], ["Ada", "Engineer!", "London"]);
await key(`${MOD}+ArrowLeft`);
await type("?");
same("Cmd+Left stays in the cell", (await grid())[1], ["Ada", "?Engineer!", "London"]);

await open();
await caret(2, 2, 3);
await key(`${MOD}+a`);
at = await where();
step("Cmd+A selects the cell's text", at.text === "Engineer" && at.cells === 0, JSON.stringify(at));
await key(`${MOD}+a`);
at = await where();
step("Cmd+A again selects every cell of the table", at.cells === 9, JSON.stringify(at));
await key(`${MOD}+a`);
at = await where();
step("Cmd+A a third time selects the note", at.text.includes("Above the table.") && at.text.includes("Below the table."), JSON.stringify(at.text));

await open();
await caret(2, 2, 3);
await key(`${MOD}+a`);
await type("Z");
g = await grid();
same("typing over Cmd+A replaces that cell only", g, [START[0], ["Ada", "Z", "London"], START[2]]);
step("…and the note around the table stays", (await md()).includes("Above the table.") && (await md()).includes("Below the table."));

await open();
await caret(2, 2);
await key("Enter");
at = await where();
step("Return goes to the cell below, its text selected", at.text === "Admiral" && at.cells === 0, JSON.stringify(at));
same("Return changes nothing", await grid(), START);
await key("Enter");
g = await grid();
at = await where();
step("Return in the last row adds a row", g.length === 4 && g[3].join("") === "" && at.cell === "" && at.focused, JSON.stringify({ g, at }));
await type("new");
same("…and the caret is in it, under the same column", (await grid())[3], ["", "new", ""]);
let text = await md();
step("…the note after the table is untouched", /\|\s*\|\s*new\s*\|\s*\|\n\nBelow the table\./.test(text), text);

await open();
await caret(3, 3);
await key(`${MOD}+Enter`);
await type("after");
text = await md();
step("Cmd+Return leaves the table for a new paragraph", /Washington \|\n\nafter\n\nBelow/.test(text), text);

await open();
await caret(2, 2);
await key("Shift+Enter");
await type("two");
same("Shift+Return is a line break in the cell", (await grid())[1], ["Ada", "Engineer⏎two", "London"]);
await key("Alt+Enter");
await type("three");
same("Option+Return is one too", (await grid())[1], ["Ada", "Engineer⏎two⏎three", "London"]);
text = await md();
step("…written as <br> in the one row", text.includes("| Ada   | Engineer<br>two<br>three | London") || /\| Ada\s+\| Engineer<br>two<br>three \| London/.test(text), text);
same("…and the table keeps its rows", (await grid()).length, 3);

await open("| A | B |\n| - | - |\n| one<br>two | <br /> |\n| **b<br/>c** | x<br> |\n");
g = await grid();
same("<br> in a cell opens as a line break; a cell of <br /> opens empty", g, [["A", "B"], ["one⏎two", ""], ["b⏎c", "x"]]);
text = await md();
same("…and is written as the file has it while nobody edits it", text, "| A | B |\n| - | - |\n| one<br>two | <br /> |\n| **b<br/>c** | x<br> |\n");
await caret(2, 1);
await type("!");
text = await md();
step("…and a row edited is written as it means", /\| one!<br>two\s+\|\s+\|/.test(text) && text.includes("| **b<br/>c** | x<br> |") && !text.includes("<br />"), text);

await open();
await caret(2, 1);
await key("Tab");
at = await where();
step("Tab goes to the next cell, its text selected", at.text === "Engineer", JSON.stringify(at));
await caret(3, 3);
await key("Tab");
g = await grid();
at = await where();
step("Tab in the last cell adds a row", g.length === 4 && at.cell === "", JSON.stringify({ g, at }));
await type("t");
same("…and goes to its first cell, with no spaces typed", (await grid()).slice(2), [START[2], ["t", "", ""]]);

await open();
await caret(1, 1);
await key("Shift+Tab");
await type("s");
at = await where();
same("Shift+Tab in the first cell stays there", [(await grid())[0][0].includes("s"), at.focused], [true, true]);

await open("| A | B |\n| - | - |\n|  | x |\n\nAfter.\n");
await caret(2, 1, 0);
await key("Backspace", 3);
await key("Delete", 2);
await type("q");
same("Backspace and Delete in an empty cell touch nothing else", await grid(), [["A", "B"], ["q", "x"]]);
await caret(2, 2, 0);
await key("Backspace", 2);
same("Backspace at a cell's start stays in the cell", await grid(), [["A", "B"], ["q", "x"]]);

/* ---------- Selecting cells ---------- */

await open();
await caret(2, 2);
await key("Shift+ArrowRight");
at = await where();
same("Shift+Right past the text selects two cells", at.cells, 2);
await key("Shift+ArrowDown");
same("Shift+Down makes it four", (await where()).cells, 4);
await key("Shift+ArrowRight", 3);
same("Shift+Right at the table's edge stays", (await where()).cells, 4);
await key("Shift+ArrowLeft", 2);
same("Shift+Left takes it the other way", (await where()).cells, 4);
await key("Shift+ArrowLeft", 3);
same("Shift+Left at the edge stays", (await where()).cells, 4);
await caret(2, 2, 0);
await key("Shift+ArrowLeft");
same("Shift+Left before the text selects cells too", (await where()).cells, 2);
same("selecting cells changes nothing", await grid(), START);

await open();
await drag(cell(2, 1), cell(3, 2));
at = await where();
same("a drag across cells selects the cells", at.cells, 4);
const marks = await page.evaluate((rows) =>
  [...document.querySelectorAll(`${rows} .selectedCell`)].map((el) => el.className.split(" ").filter((n) => n.startsWith("selected-")).sort().join(" ")), ROWS);
same("the selection knows its edges and where it started", marks, [
  "selected-first selected-left selected-top",
  "selected-right selected-top",
  "selected-bottom selected-left",
  "selected-bottom selected-right",
]);
await page.screenshot({ path: SHOTS + `table-cells-selected-${WEBKIT ? "webkit" : "chromium"}.png` });
await type("Z");
same("typing over selected cells replaces the one it started in", await grid(), [START[0], ["Z", "Engineer", "London"], START[2]]);

await open();
await cell(2, 1).click();
await cell(3, 3).click({ modifiers: ["Shift"] });
same("Shift+click selects from the caret's cell to the clicked one", (await where()).cells, 6);
await key("ArrowRight");
at = await where();
step("an arrow moves the selection one cell from where it started", at.cells === 1 && (await page.locator(`${ROWS} .selectedCell`).textContent()) === "Engineer", JSON.stringify(at));
await key("ArrowDown");
same("…and Down goes down", await page.locator(`${ROWS} .selectedCell`).textContent(), "Admiral");
await key("Enter");
at = await where();
step("Return starts typing in that cell", at.collapsed && at.cells === 0 && at.cell === "Admiral", JSON.stringify(at));
await type("!");
same("…at the end of its text", (await grid())[2], ["Grace", "Admiral!", "Washington"]);
await cell(3, 2).click({ clickCount: 3 });
await key("ArrowDown");
at = await where();
step("Down from the last row leaves the table", at.cells === 0 && at.block === "Below the table.", JSON.stringify(at));

await open();
await drag(cell(2, 1), cell(2, 3));
await key("Backspace");
same("Delete empties the selected cells and keeps them", await grid(), [START[0], ["", "", ""], START[2]]);
await key("Backspace");
same("Delete on a whole row that is empty removes it", await grid(), [START[0], START[2]]);
await drag(cell(2, 1), cell(2, 3));
await key("Backspace", 2);
same("…but not the last row under the header", await grid(), [START[0], ["", "", ""]]);
await drag(cell(1, 1), cell(1, 3));
await key("Backspace", 2);
same("…and never the header row", await grid(), [["", "", ""], ["", "", ""]]);

await open();
await drag(cell(1, 2), cell(3, 2));
await key("Delete", 2);
same("Delete on a whole column that is empty removes it", await grid(), [["Name", "Location"], ["Ada", "London"], ["Grace", "Washington"]]);

/* ---------- The note around a table ---------- */

await open();
await caretIn("Above the table.");
await key("Shift+ArrowDown");
at = await where();
step("Shift+Down from above takes the whole table", at.text.includes("Name") && at.text.includes("Washington") && at.cells === 0, JSON.stringify(at.text));
await key("Shift+ArrowUp");
at = await where();
step("Shift+Up gives it back whole", !at.text.includes("Name"), JSON.stringify(at.text));
await key("Shift+ArrowDown");
await key("Backspace");
text = await md();
at = await where();
step("deleting a selection that reaches into a table takes the table, never some rows", at.tables === 0 && !text.includes("|") && text.includes("Below the table."), text);

await open();
const above = await center(page.locator(".milkdown .ProseMirror > p", { hasText: "Above the table." }));
const inside = await center(cell(2, 2));
await page.mouse.move(above.x, above.y);
await page.mouse.down();
await page.mouse.move(inside.x, inside.y, { steps: 6 });
await page.mouse.up();
await sleep(150);
at = await where();
step("a drag from the note into a table takes the whole table", at.text.includes("Washington") && at.cells === 0, JSON.stringify(at.text));
await type("Q");
text = await md();
at = await where();
step("typing over it leaves no part of a table", at.tables === 0 && !text.includes("|") && text.includes("Below the table."), text);

/* ---------- Paste ---------- */

await open();
await caret(2, 2);
await clipboard("paste", { "text/html": SHEETS, "text/plain": "P1\tP2\nP3\tP4" });
at = await where();
same("cells from a spreadsheet fill cells from the caret's", await grid(), [START[0], ["Ada", "P1", "P2"], ["Grace", "P3", "P4"]]);
same("…in the one table, and are selected", [at.tables, at.cells], [1, 4]);

await open();
await caret(3, 3);
await clipboard("paste", { "text/html": SHEETS, "text/plain": "P1\tP2\nP3\tP4" });
same("a paste past the table's end grows it", await grid(), [
  ["Name", "Role", "Location", ""],
  ["Ada", "Engineer", "London", ""],
  ["Grace", "Admiral", "P1", "P2"],
  ["", "", "P3", "P4"],
]);
text = await md();
step("…and it opens again as the same table", /\| Grace\s+\| Admiral\s+\| P1\s+\| P2\s+\|\n\|\s+\|\s+\| P3\s+\| P4\s+\|\n\nBelow/.test(text), text);

await open();
await caret(2, 1);
await clipboard("paste", { "text/plain": 'a\tb\n"two\nlines"\t"say ""hi"""' });
same("tab-separated text fills cells too, quoted ones whole", await grid(), [START[0], ["a", "b", "London"], ["two⏎lines", 'say "hi"', "Washington"]]);

await open();
await caret(2, 2);
await clipboard("paste", { "text/plain": "one\ntwo\n\nthree" });
same("text with line breaks stays in the one cell", await grid(), [START[0], ["Ada", "Engineerone⏎two⏎three", "London"], START[2]]);
text = await md();
step("…as <br>, so the row is still one line", text.includes("Engineerone<br>two<br>three"), text);

await open();
await caret(2, 2);
await clipboard("paste", { "text/plain": "# Title\n\n- item\n- more\n\n| x | y |\n| - | - |\n| 1 | 2 |\n\ntail" });
g = await grid();
at = await where();
step("blocks pasted into a cell become its lines, not blocks", at.tables === 1 && g.length === 3 && g[1][1].startsWith("EngineerTitle⏎item⏎more⏎"), JSON.stringify(g));

await open();
await drag(cell(2, 1), cell(3, 2));
const copied = await clipboard("copy");
step("copied cells are a table for other apps", /^<meta charset="utf-8"><table><tbody><tr><td>Ada<\/td><td>Engineer<\/td><\/tr><tr><td>Grace<\/td><td>Admiral<\/td><\/tr><\/tbody><\/table>$/.test(copied.html), copied.html);
step("…and a markdown table as text", /^\| Ada\s+\| Engineer \|\n\| -+ \| -+ \|\n\| Grace \| Admiral\s+\|$/.test(copied.text), JSON.stringify(copied.text));
await caret(2, 3);
await clipboard("paste", { "text/plain": copied.text, "text/html": copied.html });
same("…which pastes back as cells", await grid(), [
  ["Name", "Role", "Location", ""],
  ["Ada", "Engineer", "Ada", "Engineer"],
  ["Grace", "Admiral", "Grace", "Admiral"],
]);

await open();
await cell(2, 2).click({ clickCount: 3 });
const one = await clipboard("copy");
same("one copied cell is its text", [one.text.trim(), one.html], ["Engineer", ""]);

await open();
await drag(cell(2, 1), cell(2, 3));
const cut = await clipboard("cut");
same("a cut empties the cells and keeps them", await grid(), [START[0], ["", "", ""], START[2]]);
step("…and holds what they had", cut.text.includes("Ada") && cut.html.includes("<td>London</td>"), JSON.stringify(cut));

await open();
await caretIn("Above the table.");
await clipboard("paste", { "text/html": SHEETS, "text/plain": "P1\tP2\nP3\tP4" });
at = await where();
same("cells pasted into the note still make a table", at.tables, 2);

// A picture's file: a cell holds none, and the table is not cut to fit it.
await open();
await caret(2, 2, 5);
await page.evaluate(async () => {
  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const dt = new DataTransfer();
  dt.items.add(new File([png], "dot.png", { type: "image/png" }));
  document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 600));
});
same("a picture's file pasted in a cell changes nothing", [await grid(), (await where()).tables], [START, 1]);

/* ---------- The slash menu, and undo ---------- */

await open("| A | B |\n| - | - |\n|  | x |\n\n");
await caret(2, 1, 0);
await type("/");
await sleep(200);
let shown = await page.evaluate(() => document.querySelector(".milkdown-slash-menu")?.dataset.show === "true");
same("a slash in a cell is a slash: no menu", [shown, (await grid())[1][0]], [false, "/"]);
await type("table");
await key("Enter");
at = await where();
same("…and /table with Return leaves one table", [at.tables, (await grid()).length], [1, 3]);
await page.locator(".milkdown .ProseMirror > p").last().click();
await type("/");
await sleep(200);
shown = await page.evaluate(() => document.querySelector(".milkdown-slash-menu")?.dataset.show === "true");
same("the slash menu still opens in the note", shown, true);
await key("Escape");

// The `@` list is open: Return is its own, not the cell below.
await open();
await caret(2, 2);
await type(" @tod");
await sleep(300);
shown = await page.evaluate(() => !!document.querySelector(".doc-mention-menu .row.selected"));
await key("Enter");
g = await grid();
at = await where();
step("Return picks from an open @ list in a cell", shown && g.length === 3 && g[1][1].length > "Engineer @tod".length && at.cell === g[1][1], JSON.stringify({ shown, g, at }));

await open();
await caret(2, 1);
await type("1");
await key("Tab");
await type("2");
await key(`${MOD}+z`);
same("undo takes back one cell's typing", (await grid())[1], ["Ada1", "Engineer", "London"]);
await key(`${MOD}+z`);
same("…then the cell before it", (await grid())[1], START[1]);

await open();
await caret(3, 3);
await type("9");
await key("Tab");
await type("r");
await key(`${MOD}+z`);
same("undo takes back what was typed in a new row", await grid(), [START[0], START[1], ["Grace", "Admiral", "Washington9"], ["", "", ""]]);
await key(`${MOD}+z`);
same("…then the row", await grid(), [START[0], START[1], ["Grace", "Admiral", "Washington9"]]);
await key(`${MOD}+z`);
same("…then the typing before it", await grid(), START);

/* ---------- A table made here, and one from somewhere else ---------- */

// The slash menu's Table entry is this app's (Editor.tsx): the table it
// makes is the one every check above is of, with nothing of Crepe's in it.
await page.goto("about:blank");
await page.goto(URL_BASE + "#" + encodeURIComponent("First.\n\nSecond.\n"));
await page.waitForSelector(".milkdown .ProseMirror > p", { timeout: 20000 });
await sleep(300);
await caretIn("Second");
await key("Enter");
await type("/tab");
await sleep(300);
same("the slash menu offers a table", await page.evaluate(() => [...document.querySelectorAll(".milkdown-slash-menu li.hover")].map((li) => li.textContent.trim())), ["Table"]);
await key("Enter");
await sleep(200);
const made = () =>
  page.evaluate((rows) => ({
    rows: [...document.querySelectorAll(rows)].map((tr) => [...tr.children].map((c) => c.tagName).join("")),
    crepe: document.querySelectorAll(".milkdown-table-block, .table-wrapper, .cell-handle, .line-handle, table.children").length,
  }), ROWS);
same("Table makes one of three columns and three rows, the first its header, and none of it is Crepe's", await made(), { rows: ["THTHTH", "TDTDTD", "TDTDTD"], crepe: 0 });
await type("Name");
same("…with the caret in its first cell", await grid(), [["Name", "", ""], ["", "", ""], ["", "", ""]]);
step("…where the line that asked for it was", /^First\.\n\nSecond\.\n\n\| Name \|/.test(await md()), await md());
await key(`${MOD}+z`, 2);
same("two undos: the typing, then the table", [(await where()).tables, await md()], [0, "First.\n\nSecond.\n"]);

// A table pasted from another app says each cell's alignment for itself,
// and its header's is its column's.
await open();
await caretIn("Below the table");
await clipboard("paste", {
  "text/html":
    '<table><tr><th style="text-align:right">A</th><th>B</th><th style="text-align:center">C</th><th style="text-align:end">D</th></tr>' +
    '<tr><td>1</td><td style="text-align:center">2</td><td style="text-align:justify">3</td><td>4</td></tr>' +
    '<tr><td style="text-align:left">5</td><td>6</td><td>7</td><td style="text-align:right">8</td></tr></table>',
  "text/plain": "A\tB\tC\tD\n1\t2\t3\t4\n5\t6\t7\t8",
});
const pasted = await page.evaluate(() => {
  const table = document.querySelectorAll(".milkdown .dk-table table")[1];
  return table ? [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => getComputedStyle(c).textAlign[0]).join("")) : null;
});
same("a table pasted into the note is aligned by its header, column by column", pasted, ["rlcr", "rlcr", "rlcr"]);
text = await md();
step("…and the note says each column's once", /\| +A +\| +B +\| +C +\| +D +\|\n\| -+: \| :-+ \| :-+: \| -+: \|\n/.test(text), text);
await key(`${MOD}+z`);
same("…one undo takes it out", (await where()).tables, 1);

/* ---------- A note that cannot be edited ---------- */

await open(undefined, "?ro=1");
await drag(cell(2, 1), cell(3, 2));
let taken = await clipboard("copy");
step("read-only: cells are selected and copied all the same", (await where()).cells === 4 && taken.html.includes("<td>Ada</td>") && taken.text.includes("| Grace | Admiral"), JSON.stringify(taken));
taken = await clipboard("cut");
same("read-only: a cut takes a copy and removes nothing", [taken.text.includes("| Grace | Admiral"), await grid()], [true, START]);
await clipboard("paste", { "text/plain": "a\tb\nc\td" });
same("read-only: a paste changes nothing", await grid(), START);

/* ---------- The iPhone's editor ---------- */

await page.close();
page = await watched({ width: 390, height: 844 });
await page.addInitScript(() => {
  window.doklinMessages = [];
});
await page.goto(`${ORIGIN}/src/ios-editor/index.html`);
await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"));
await page.evaluate(() =>
  window.doklin.load({
    markdown: "Above.\n\n| Name | Role |\n| --- | --- |\n| Ada | Engineer |\n| Grace | Admiral |\n\nBelow.\n",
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
await page.waitForSelector(ROWS, { timeout: 20000 });
await sleep(300);
const written = () => page.evaluate(() => window.doklin.markdown().markdown);

await cell(2, 1).click();
at = await where();
step("iPhone: one tap gives a caret", at.collapsed && !at.node && at.cells === 0 && at.cell === "Ada", JSON.stringify(at));
await caret(2, 1);
await key("Enter");
await type("1");
await key("Enter");
await type("2");
same("iPhone: Return is the cell below, and a new row after the last", await grid(), [
  ["Name", "Role"],
  ["Ada", "Engineer"],
  ["1", "Admiral"],
  ["2", ""],
]);
await caret(2, 2);
await key("Shift+Enter");
await type("II");
text = await written();
step("iPhone: a line break in a cell is written as the tag", /\| Ada\s+\| Engineer<br>II \|/.test(text), text);
await caret(2, 1, 1);
await key(`${MOD}+a`);
same("iPhone: select all in a cell is the cell's text", (await where()).text, "Ada");
await caret(3, 1, 0);
await clipboard("paste", { "text/plain": "a\tb\tc\nd\te\tf" });
same("iPhone: pasted cells fill the table, which grows", await grid(), [
  ["Name", "Role", ""],
  ["Ada", "Engineer⏎II", ""],
  ["a", "b", "c"],
  ["d", "e", "f"],
]);
text = await written();
step("iPhone: the note around the table is as it was", text.startsWith("Above.\n\n| Name") && text.endsWith("\n\nBelow.\n"), text);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
