// Drives what rearranges a table (src/tableGrips.ts, src/TableMenu.tsx,
// src/tableCommands.ts and the row keys of src/tableCells.ts) against the
// real Editor: the grips and the bars, the three menus and every entry in
// them, sorting, a grip dragged, Esc and the keys for rows. Each thing done
// is one undo step and leaves the note around the table alone.
// Needs the repo-root vite dev server (port 1420, or PORT). ENGINE=webkit
// runs it in the engine the apps have; the default is Chromium.
//
// The clipboard a menu reads and writes (`navigator.clipboard`) is stood in
// for here: whether a browser grants the real one is the browser's to say.
// So is the platform's own Paste (`Backend.paste`, the harness page's ?own=1).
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
const page = await browser.newPage({ viewport: { width: 1180, height: 940 } });
page.on("pageerror", (e) => {
  console.log("PAGEERROR:", e.message);
  step("no page error", false, e.message);
});
await page.addInitScript(() => {
  const board = { text: "", refuse: false, reads: 0 };
  window.__board = board;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text) => {
        board.text = text;
      },
      read: async () => {
        board.reads++;
        if (board.refuse) throw new DOMException("refused", "NotAllowedError");
        return [{ types: ["text/plain"], getType: async (type) => new Blob([board.text], { type }) }];
      },
    },
  });
  // What a copy or a cut put on the clipboard, read once the editor has
  // answered the event.
  window.__taken = [];
  for (const kind of ["copy", "cut"]) {
    window.addEventListener(kind, (e) => window.__taken.push({ kind, text: e.clipboardData.getData("text/plain") }));
  }
});

const ORIGIN = `http://localhost:${process.env.PORT ?? 1420}`;
const URL_BASE = `${ORIGIN}/verify-harness/table-cells.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROWS = ".milkdown .dk-table table tbody tr";
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const near = (a, b, by = 2) => Math.abs(a - b) <= by;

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
const EMPTY = ["", "", ""];
const cell = (r, c) => page.locator(`${ROWS}:nth-child(${r}) > :nth-child(${c})`);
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
  ).then(() => sleep(150));
const where = () =>
  page.evaluate(() => {
    const s = getSelection();
    const el = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement);
    const inCell = el && el.closest("td,th");
    return {
      collapsed: s.isCollapsed,
      cell: inCell ? inCell.textContent : null,
      cells: document.querySelectorAll(".milkdown .dk-table table .selectedCell").length,
      tables: document.querySelectorAll(".milkdown .dk-table table").length,
    };
  });
// The selected cells, each as row.column.
const picked = () =>
  page.evaluate(
    (rows) =>
      [...document.querySelectorAll(rows)]
        .flatMap((tr, r) => [...tr.children].flatMap((td, c) => (td.classList.contains("selectedCell") ? [`${r + 1}.${c + 1}`] : [])))
        .join(" "),
    ROWS,
  );
const key = async (k, n = 1) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(k);
    await sleep(60);
  }
};
const undo = (n = 1) => key(`${MOD}+z`, n);
const type = async (t) => {
  await page.keyboard.type(t, { delay: 15 });
  await sleep(80);
};
const drag = async (from, to) => {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  const at = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.mouse.move(at(a).x, at(a).y);
  await page.mouse.down();
  await page.mouse.move((at(a).x + at(b).x) / 2, (at(a).y + at(b).y) / 2, { steps: 4 });
  await page.mouse.move(at(b).x, at(b).y, { steps: 4 });
  await page.mouse.up();
  await sleep(150);
};

// What of the grips' layer shows: each piece with its middle and its edges.
const tools = async () => {
  await sleep(120);
  return page.evaluate(() => {
    const seen = (el) => !el.hidden && getComputedStyle(el).display !== "none";
    const all = (selector) =>
      [...document.querySelectorAll(`.table-tools ${selector}`)].filter(seen).map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height, selected: el.classList.contains("is-selected") };
      });
    return {
      columns: all(".table-grip.is-column"),
      rows: all(".table-grip.is-row"),
      addColumn: all(".table-add.is-column")[0] ?? null,
      addRow: all(".table-add.is-row")[0] ?? null,
      drop: all(".table-drop")[0] ?? null,
    };
  });
};
const shown = (t) => [t.columns.length, t.rows.length, !!t.addColumn, !!t.addRow];
// The grip of a column or a row, counted from 1, if it shows.
const gripOf = async (axis, n) => {
  const t = await tools();
  const box = await (axis === "column" ? cell(1, n) : cell(n, 1)).boundingBox();
  const on = (g) => (axis === "column" ? g.x > box.x && g.x < box.x + box.width : g.y > box.y && g.y < box.y + box.height);
  return (axis === "column" ? t.columns : t.rows).find(on) ?? null;
};
const press = async (point, options = {}) => {
  if (!point) {
    step("there is something to press", false);
    return;
  }
  await page.mouse.click(point.x, point.y, options);
  await sleep(180);
};
// The open menu's entries, top to bottom; one that is greyed out in brackets.
const menu = () =>
  page.evaluate(() => {
    const root = document.querySelector(".tree-context-menu:not(.sidebar-submenu)");
    if (!root) return null;
    const entries = root.querySelectorAll(":scope > .sidebar-menu-item, :scope > .sidebar-menu-more > .sidebar-menu-item, :scope > .sidebar-menu-choices");
    return [...entries].map((el) => {
      const label = el.getAttribute("aria-label") ?? el.firstChild.textContent;
      return el.disabled ? `(${label})` : label;
    });
  });
const pick = async (label) => {
  const found = await page.evaluateHandle(
    (label) =>
      [...document.querySelectorAll(".tree-context-menu .sidebar-menu-item, .tree-context-menu .sidebar-menu-choice")].find(
        (el) => (el.getAttribute("aria-label") ?? el.firstChild.textContent) === label && !el.disabled,
      ) ?? null,
    label,
  );
  const el = found.asElement();
  if (!el) {
    step(`the menu offers "${label}"`, false, JSON.stringify(await menu()));
    return;
  }
  await el.click();
  await sleep(200);
};
const columnMenu = async (n, row = 2) => {
  await caret(row, n);
  await press(await gripOf("column", n), { button: "right" });
};
const rowMenu = async (n) => {
  await caret(n, 1);
  await press(await gripOf("row", n), { button: "right" });
};

/* ---------- The grips and the bars ---------- */

await open();
let t = await tools();
same("nothing shows before the table is touched", shown(t), [0, 0, false, false]);
await cell(2, 2).click();
t = await tools();
let table = await page.locator(".milkdown .dk-table table").boundingBox();
let box = await cell(2, 2).boundingBox();
step(
  "the caret's column has a grip on the table's top edge",
  t.columns.length === 1 && near(t.columns[0].x, box.x + box.width / 2) && near(t.columns[0].y, table.y),
  JSON.stringify([t.columns, box, table]),
);
step(
  "…and its row one on the table's left edge",
  t.rows.length === 1 && near(t.rows[0].x, table.x) && near(t.rows[0].y, box.y + box.height / 2),
  JSON.stringify([t.rows, box, table]),
);
step(
  "a bar runs down the right edge and one along the bottom",
  !!t.addColumn && near(t.addColumn.left, table.x + table.width + 6) && near(t.addColumn.h, table.height) && !!t.addRow && near(t.addRow.top, table.y + table.height + 6) && near(t.addRow.w, table.width),
  JSON.stringify([t.addColumn, t.addRow, table]),
);
await cell(3, 3).hover();
t = await tools();
step("the cell under the pointer has a pair of its own", t.columns.length === 2 && t.rows.length === 2 && !!(await gripOf("column", 3)) && !!(await gripOf("row", 3)), JSON.stringify(t));
await cell(2, 2).hover();
same("…and none where the caret's pair already is", shown(await tools()), [1, 1, true, true]);
await page.mouse.move(700, 900);
t = await tools();
same("the pointer gone, the caret's pair and the bars stay", shown(t), [1, 1, true, true]);
await page.evaluate(() => document.activeElement.blur());
same("the editor left, nothing shows", shown(await tools()), [0, 0, false, false]);
await cell(2, 1).hover();
same("…until the pointer is on a cell, the caret's own row included", [shown(await tools()), !!(await gripOf("row", 2)), !!(await gripOf("column", 1))], [[1, 1, true, true], true, true]);

/* ---------- A grip clicked ---------- */

await open();
await cell(2, 2).click();
let g = await gripOf("column", 2);
await press(g);
same("a click on a column's grip selects the column", await picked(), "1.2 2.2 3.2");
g = await gripOf("column", 2);
same("…fills the grip in, and opens no menu", [g?.selected, await menu()], [true, null]);
await press(g);
// Fit to content is greyed out: the column has no width of its own
// (drive-table-resize.mjs sets one, and fits it).
same("a second click opens the column's menu", await menu(), [
  "Insert left",
  "Insert right",
  "Duplicate",
  "Move left",
  "Move right",
  "Sort A to Z",
  "Sort Z to A",
  "Align",
  "(Fit to content)",
  "Colour",
  "Clear contents",
  "Delete column",
]);
await press(g);
same("a third puts it away, the column still selected", [await menu(), await picked()], [null, "1.2 2.2 3.2"]);
await press(g);
step("…and a fourth brings it back", (await menu()) !== null);
await key("Escape");
same("Esc closes the menu and nothing more", [await menu(), await picked()], [null, "1.2 2.2 3.2"]);

await cell(3, 1).hover();
await press(await gripOf("row", 3), { button: "right" });
same("a right-click on a row's grip selects the row and opens its menu", [await picked(), await menu()], [
  "3.1 3.2 3.3",
  ["Insert above", "Insert below", "Duplicate", "Move up", "(Move down)", "Colour", "Clear contents", "Delete row"],
]);
await cell(1, 1).click();
same("a press elsewhere closes it", await menu(), null);
await press(await gripOf("row", 1), { button: "right" });
same("the header row's menu greys out what a header cannot do", await menu(), [
  "(Insert above)",
  "Insert below",
  "Duplicate",
  "(Move up)",
  "(Move down)",
  "Colour",
  "Clear contents",
  "(Delete row)",
]);

await open();
await cell(2, 1).click();
await press(await gripOf("column", 1));
await cell(2, 2).hover();
g = await gripOf("column", 2);
await page.keyboard.down("Shift");
await press(g);
await page.keyboard.up("Shift");
same("Shift+click on another grip selects the columns between", await picked(), "1.1 1.2 2.1 2.2 3.1 3.2");
await press(g, { button: "right" });
same("their menu is about both", [(await menu())?.at(-1), await picked()], ["Delete columns", "1.1 1.2 2.1 2.2 3.1 3.2"]);
await pick("Delete columns");
same("…and Delete columns removes both", await grid(), [["Location"], ["London"], ["Washington"]]);
await press(await gripOf("column", 1), { button: "right" });
same("the last column cannot be deleted", (await menu())?.at(-1), "(Delete column)");
await key("Escape");
await undo();
same("one undo brings both columns back", await grid(), START);

/* ---------- A column's menu ---------- */

await open();
await columnMenu(2);
await pick("Insert left");
same("Insert left puts an empty column before it", await grid(), [
  ["Name", "", "Role", "Location"],
  ["Ada", "", "Engineer", "London"],
  ["Grace", "", "Admiral", "Washington"],
]);
await type("N");
same("…with the caret in it", (await grid())[0], ["Name", "N", "Role", "Location"]);
await undo();
same("undo takes back the typing", (await grid())[0], ["Name", "", "Role", "Location"]);
await undo();
same("…then the column, in one step", await grid(), START);
await columnMenu(2);
await pick("Insert right");
same("Insert right puts one after it", (await grid())[0], ["Name", "Role", "", "Location"]);
await undo();
await columnMenu(2);
await pick("Duplicate");
same("Duplicate copies the column beside itself", await grid(), [
  ["Name", "Role", "Role", "Location"],
  ["Ada", "Engineer", "Engineer", "London"],
  ["Grace", "Admiral", "Admiral", "Washington"],
]);
same("…and selects the copy", await picked(), "1.3 2.3 3.3");
await undo();
same("one undo takes the copy back", await grid(), START);

await columnMenu(1);
same("the first column cannot move left", (await menu())?.slice(3, 5), ["(Move left)", "Move right"]);
await pick("Move right");
same("Move right swaps it with the next", await grid(), [
  ["Role", "Name", "Location"],
  ["Engineer", "Ada", "London"],
  ["Admiral", "Grace", "Washington"],
]);
g = await gripOf("column", 2);
same("…the column still selected where it went, and its grip with it", [await picked(), g?.selected], ["1.2 2.2 3.2", true]);
await press(g);
await pick("Move right");
same("again, to the end", (await grid())[0], ["Role", "Location", "Name"]);
await press(await gripOf("column", 3));
same("the last column cannot move right", (await menu())?.slice(3, 5), ["Move left", "(Move right)"]);
await pick("Move left");
same("Move left takes it back one", (await grid())[0], ["Role", "Name", "Location"]);
await undo(3);
same("three undos, three moves back", await grid(), START);

const alignment = async (c) => {
  const text = await md();
  const rule = text.split("\n").find((line) => /^\|[\s:|-]+\|$/.test(line)) ?? "";
  return [await cell(2, c).evaluate((el) => getComputedStyle(el).textAlign), rule.split("|").slice(1, -1).map((s) => s.trim())[c - 1]];
};
await columnMenu(3);
same("a column the note says nothing about is marked as aligned left", await page.locator(".sidebar-menu-choice[aria-pressed=true]").getAttribute("aria-label"), "Align left");
await pick("Align right");
let aligned = await alignment(3);
step("Align right aligns the column, and the note says so", aligned[0] === "right" && /^-+:$/.test(aligned[1]), JSON.stringify(aligned));
await columnMenu(3);
same("the menu marks how the column is aligned", await page.locator(".sidebar-menu-choice[aria-pressed=true]").getAttribute("aria-label"), "Align right");
await pick("Align centre");
aligned = await alignment(3);
step("Align centre does the same", aligned[0] === "center" && /^:-+:$/.test(aligned[1]), JSON.stringify(aligned));
same("…and leaves the other columns as they were", (await alignment(2))[0], (await alignment(1))[0]);
await undo(2);

await columnMenu(2);
await pick("Clear contents");
same("Clear contents empties the column and keeps it", await grid(), [
  ["Name", "", "Location"],
  ["Ada", "", "London"],
  ["Grace", "", "Washington"],
]);
await undo();
await columnMenu(2);
await pick("Delete column");
same("Delete column removes it", await grid(), [
  ["Name", "Location"],
  ["Ada", "London"],
  ["Grace", "Washington"],
]);
await type("!");
same("…and leaves the caret in the column that took its place", (await grid())[0], ["Name", "Location!"]);
await undo(2);
same("undo brings the column back", await grid(), START);

/* ---------- A column's alignment, kept whole ---------- */

// Nothing looks a table's cells over after a change (src/tables.ts): what
// makes a cell or moves one keeps its column's alignment itself.
const ALIGNED = `| Name | Amount | Note |
| :--- | ---: | :---: |
| Ada | 10 | a |
| Grace | 200 | b |
`;
// Each column's alignment down its cells, a letter a cell.
const down = () =>
  page.evaluate((rows) => {
    const cells = [...document.querySelectorAll(rows)].map((tr) => [...tr.children].map((c) => getComputedStyle(c).textAlign[0]));
    return cells[0].map((_, c) => cells.map((row) => row[c]).join(""));
  }, ROWS);
await open(ALIGNED);
same("every cell of a column is aligned as the note says", await down(), ["lll", "rrr", "ccc"]);
await rowMenu(2);
await pick("Insert below");
same("a row put in takes each column's alignment", await down(), ["llll", "rrrr", "cccc"]);
await rowMenu(3);
await pick("Duplicate");
await caret(5, 3);
await key("Enter");
same("…as do a row copied and one made by Return in the last", await down(), ["llllll", "rrrrrr", "cccccc"]);
await undo(3);
await columnMenu(2);
await pick("Insert right");
same("a column put in is aligned left, the rest as they were", await down(), ["lll", "rrr", "lll", "ccc"]);
await columnMenu(2);
await pick("Duplicate");
same("a column copied is aligned as the one it copies", await down(), ["lll", "rrr", "rrr", "lll", "ccc"]);
await columnMenu(5);
await pick("Move left");
same("a column moved takes its alignment with it", await down(), ["lll", "rrr", "rrr", "ccc", "lll"]);
await press((await tools()).addColumn);
await press((await tools()).addRow);
same("the bars add a column aligned left and a row aligned as each column", await down(), ["llll", "rrrr", "rrrr", "cccc", "llll", "llll"]);
await columnMenu(2);
await pick("Sort Z to A");
same("sorting leaves every column's alignment", await down(), ["llll", "rrrr", "rrrr", "cccc", "llll", "llll"]);
const ruled = (await md()).split("\n").find((line) => /^\|[\s:|-]+\|$/.test(line)) ?? "";
step("…and the note says each column's once", /^\| :-+ \| -+: \| -+: \| :-+: \| :-+ \| :-+ \|$/.test(ruled), ruled);

/* ---------- Sorting ---------- */

const SORT = `Above.

| Item | Qty | Due | Owner |
| --- | --- | --- | --- |
| Tent | 10 | 12 Dec | maya |
| Stove | 9 | 5 Dec | Jonas |
| Rope | 100 | 19 Dec | |
| Lamp | | 1 Dec | priya |

Below.
`;
const items = async () => (await grid()).slice(1).map((row) => row[0]);
await open(SORT);
await columnMenu(2);
await pick("Sort A to Z");
same("numbers sort as numbers, the empty cell last", await items(), ["Stove", "Tent", "Rope", "Lamp"]);
same("the header row stays first", (await grid())[0], ["Item", "Qty", "Due", "Owner"]);
same("the column stays selected", await picked(), "1.2 2.2 3.2 4.2 5.2");
await press(await gripOf("column", 2));
await pick("Sort Z to A");
same("Z to A turns them round, the empty cell still last", await items(), ["Rope", "Tent", "Stove", "Lamp"]);
await columnMenu(3);
await pick("Sort A to Z");
same("dates sort by the day", await items(), ["Lamp", "Stove", "Tent", "Rope"]);
await columnMenu(4);
await pick("Sort A to Z");
same("words sort whatever their case", await items(), ["Stove", "Tent", "Lamp", "Rope"]);
await undo();
same("a sort is one undo step", await items(), ["Lamp", "Stove", "Tent", "Rope"]);
let text = await md();
step("the note around the table is as it was", text.startsWith("Above.\n\n| Item") && text.endsWith("\n\nBelow.\n"), text);

/* ---------- A row's menu ---------- */

await open();
await rowMenu(2);
same("the first row under the header cannot move up", (await menu())?.filter((label) => label.startsWith("(")), ["(Move up)"]);
await pick("Insert above");
same("Insert above puts an empty row over it", await grid(), [START[0], EMPTY, START[1], START[2]]);
await type("n");
same("…with the caret in it", (await grid())[1], ["n", "", ""]);
await undo(2);
same("two undos: the typing, then the row", await grid(), START);
await rowMenu(2);
await pick("Insert below");
same("Insert below puts one under it", await grid(), [START[0], START[1], EMPTY, START[2]]);
await undo();
await rowMenu(2);
await pick("Duplicate");
same("Duplicate copies the row under itself, and selects the copy", [await grid(), await picked()], [[START[0], START[1], START[1], START[2]], "3.1 3.2 3.3"]);
await undo();
await rowMenu(2);
await pick("Move down");
same("Move down swaps it with the next, the row still selected", [await grid(), await picked()], [[START[0], START[2], START[1]], "3.1 3.2 3.3"]);
await undo();
await rowMenu(3);
await pick("Move up");
same("Move up does the same the other way", [await grid(), await picked()], [[START[0], START[2], START[1]], "2.1 2.2 2.3"]);
await undo();
await rowMenu(2);
await pick("Clear contents");
same("Clear contents empties the row and keeps it", await grid(), [START[0], EMPTY, START[2]]);
await undo();
await rowMenu(2);
await pick("Delete row");
same("Delete row removes it", await grid(), [START[0], START[2]]);
await type("!");
same("…and leaves the caret in the row that took its place", (await grid())[1], ["Grace!", "Admiral", "Washington"]);
await rowMenu(2);
same("the last row under the header cannot be deleted", (await menu())?.at(-1), "(Delete row)");
await key("Escape");
await rowMenu(1);
await pick("Duplicate");
same("the header row's copy goes under it", (await grid()).slice(0, 2), [START[0], START[0]]);
same("…as an ordinary row", [await cell(1, 1).evaluate((el) => el.tagName), await cell(2, 1).evaluate((el) => el.tagName), await picked()], ["TH", "TD", "2.1 2.2 2.3"]);

/* ---------- A cell's menu ---------- */

const CELL_MENU = ["Cut", "Copy", "Paste", "Insert row above", "Insert row below", "Insert column left", "Insert column right", "Delete row", "Delete column", "Colour", "Copy table as", "Delete table"];
await open();
await cell(3, 3).click();
await cell(2, 2).click({ button: "right" });
await sleep(200);
same("a right-click on another cell selects it and opens the cell's menu", [await picked(), await menu()], ["2.2", CELL_MENU]);
await pick("Insert row above");
same("Insert row above, from a cell", await grid(), [START[0], EMPTY, START[1], START[2]]);
await type("x");
same("…the caret in the new row, in the cell's column", (await grid())[1], ["", "x", ""]);
await undo(2);
await cell(2, 2).click({ button: "right" });
await sleep(200);
await pick("Insert column right");
same("Insert column right, from a cell", (await grid())[1], ["Ada", "Engineer", "", "London"]);
await undo();

await cell(2, 2).click();
await cell(2, 2).click({ button: "right" });
await sleep(200);
let at = await where();
step("on the caret's own cell the menu opens and no cell is selected", at.cells === 0 && at.cell === "Engineer" && (await menu()) !== null, JSON.stringify(at));
await key("Escape");

await drag(cell(2, 1), cell(3, 2));
await cell(3, 1).click({ button: "right" });
await sleep(200);
same("inside selected cells the selection stays, and the menu is about all of them", [await picked(), (await menu())?.slice(7, 10)], [
  "2.1 2.2 3.1 3.2",
  ["Clear contents", "(Delete rows)", "Delete columns"],
]);
await pick("Clear contents");
same("Clear contents empties them", await grid(), [START[0], ["", "", "London"], ["", "", "Washington"]]);
await undo();
await drag(cell(2, 1), cell(3, 2));
await cell(3, 2).click({ button: "right" });
await sleep(200);
await pick("Delete columns");
same("Delete columns removes every column they are in", await grid(), [["Location"], ["London"], ["Washington"]]);
await undo();
await drag(cell(2, 1), cell(2, 2));
await cell(3, 3).click({ button: "right" });
await sleep(200);
same("a right-click outside them selects that cell alone", await picked(), "3.3");
await pick("Delete row");
same("Delete row, from a cell", await grid(), [START[0], START[1]]);
await undo();
same("…undone in one step", await grid(), START);

await open(SORT);
await cell(4, 4).click();
await cell(4, 4).click({ button: "right" });
await sleep(200);
same("with nothing selected there is nothing to cut or copy", (await menu())?.slice(0, 3), ["(Cut)", "(Copy)", "Paste"]);
await key("Escape");

await open();
await drag(cell(2, 1), cell(3, 2));
await cell(2, 1).click({ button: "right" });
await sleep(200);
await pick("Copy");
let taken = await page.evaluate(() => window.__taken);
step("Copy copies the selected cells", taken.length === 1 && taken[0].kind === "copy" && taken[0].text.includes("Ada") && taken[0].text.includes("Admiral") && !taken[0].text.includes("London"), JSON.stringify(taken));
same("…and leaves them selected", await picked(), "2.1 2.2 3.1 3.2");
await cell(2, 1).click({ button: "right" });
await sleep(200);
await pick("Cut");
taken = await page.evaluate(() => window.__taken);
step("Cut copies them and empties them", taken.length === 2 && taken[1].kind === "cut" && taken[1].text.includes("Admiral"), JSON.stringify(taken));
same("…the table's shape kept", await grid(), [START[0], ["", "", "London"], ["", "", "Washington"]]);
await undo();
// A selection that ends in an empty cell: the browser has no text selected
// there for a copy of its own.
await open();
await columnMenu(2);
await pick("Clear contents");
await drag(cell(3, 1), cell(2, 2));
await cell(3, 1).click({ button: "right" });
await sleep(200);
await pick("Copy");
taken = await page.evaluate(() => window.__taken);
step("Copy works on a selection that ends in an empty cell", taken.length === 1 && taken[0].text.includes("Grace") && taken[0].text.includes("Ada"), JSON.stringify(taken));

await open();
await page.evaluate(() => {
  window.__board.text = "a\tb\nc\td";
});
await cell(2, 2).click({ button: "right" });
await sleep(200);
await pick("Paste");
await sleep(200);
same("Paste pastes what is on the clipboard where the selection is", await grid(), [START[0], ["Ada", "a", "b"], ["Grace", "c", "d"]]);
await undo();
await page.evaluate(() => {
  window.__board.refuse = true;
});
await cell(2, 2).click({ button: "right" });
await sleep(200);
await pick("Paste");
await sleep(200);
const notice = await page.evaluate(() => window.__notice ?? "");
const REFUSED = /^Paste isn't available from a menu here\. Press \S+ to paste\.$/;
step("a clipboard that will not be read is said in a sentence", REFUSED.test(notice) && JSON.stringify(await grid()) === JSON.stringify(START), notice);

// Where the platform has a Paste of its own (the Mac app), the menu asks for
// that and never reads the clipboard through the page.
await open(undefined, "?own=1");
await page.evaluate(() => {
  window.__own.text = "a\tb\nc\td";
  window.__board.text = "not this";
});
await cell(2, 2).click({ button: "right" });
await sleep(200);
await pick("Paste");
await sleep(200);
same("Paste asks the platform for its own paste, where it has one", await page.evaluate(() => [window.__own.asked, window.__board.reads]), [1, 0]);
same("…which lands where the selection is", await grid(), [START[0], ["Ada", "a", "b"], ["Grace", "c", "d"]]);
await undo();
await drag(cell(2, 1), cell(3, 1));
await cell(2, 1).click({ button: "right" });
await sleep(200);
await pick("Paste");
await sleep(200);
same("…in the cells selected", await grid(), [START[0], ["a", "b", "London"], ["c", "d", "Washington"]]);
await undo();
await page.evaluate(() => {
  window.__own.fail = true;
  window.__notice = "";
});
await cell(2, 2).click({ button: "right" });
await sleep(200);
await pick("Paste");
await sleep(200);
const unpasted = await page.evaluate(() => window.__notice ?? "");
step("a platform's paste that fails is said in the same sentence", REFUSED.test(unpasted) && JSON.stringify(await grid()) === JSON.stringify(START), unpasted);

const CSV = `| Name | Note |
| --- | --- |
| Ada | London, UK |
| Grace | say "hi" |
| Lin | two<br>lines |
`;
await open(CSV);
await cell(2, 1).click({ button: "right" });
await sleep(200);
await page.locator(".tree-context-menu .sidebar-menu-more > .sidebar-menu-item", { hasText: "Copy table as" }).hover();
await sleep(150);
same("Copy table as opens a second menu", await page.locator(".sidebar-submenu .sidebar-menu-item").allTextContents(), ["Markdown", "CSV"]);
await pick("CSV");
same("…CSV, fields quoted where they need to be", await page.evaluate(() => window.__board.text), 'Name,Note\nAda,"London, UK"\nGrace,"say ""hi"""\nLin,"two\nlines"');
same("the menu is closed after it", await menu(), null);
await cell(2, 1).click({ button: "right" });
await sleep(200);
await page.locator(".tree-context-menu .sidebar-menu-more > .sidebar-menu-item", { hasText: "Copy table as" }).click();
await sleep(150);
await pick("Markdown");
const lines = (await page.evaluate(() => window.__board.text)).split("\n").map((line) => line.split("|").slice(1, -1).map((s) => s.trim()));
step(
  "…Markdown, the table as the note has it",
  lines.length === 5 && JSON.stringify(lines[0]) === '["Name","Note"]' && lines[1].every((s) => /^:?-+:?$/.test(s)) && JSON.stringify(lines[4]) === '["Lin","two<br>lines"]',
  JSON.stringify(lines),
);

await open();
await cell(2, 2).click({ button: "right" });
await sleep(200);
await pick("Delete table");
same("Delete table removes the table", (await where()).tables, 0);
text = await md();
step("…and nothing else", /Above the table\.\n\nBelow the table\./.test(text), text);
await undo();
same("one undo brings it back", await grid(), START);

/* ---------- The bars ---------- */

await open();
await cell(2, 2).click();
await press((await tools()).addRow);
same("the bottom bar adds a row at the end", await grid(), [...START, EMPTY]);
await type("r");
same("…the caret in its first cell", (await grid())[3], ["r", "", ""]);
await undo(2);
same("undone: the typing, then the row", await grid(), START);
await cell(2, 2).click();
await press((await tools()).addColumn);
same("the right bar adds a column at the end", (await grid()).map((row) => row.length), [4, 4, 4]);
await type("c");
same("…the caret in its header", (await grid())[0], ["Name", "Role", "Location", "c"]);
await undo(2);
same("undone the same way", await grid(), START);

const TWO = `| A | B |
| --- | --- |
| 1 | 2 |

Between.

| C | D |
| --- | --- |
| 3 | 4 |
`;
await open(TWO);
const second = page.locator(".milkdown .dk-table table").nth(1);
await page.locator(".milkdown .dk-table table").nth(0).locator("tbody tr:nth-child(2) > :nth-child(1)").click();
await second.locator("tbody tr:nth-child(2) > :nth-child(2)").hover();
t = await tools();
box = await second.boundingBox();
step("the caret in one table and the pointer on another: a pair of grips each", t.columns.length === 2 && t.rows.length === 2, JSON.stringify(shown(t)));
step("…and the bars beside the pointer's table", !!t.addRow && near(t.addRow.top, box.y + box.height + 6), JSON.stringify([t.addRow, box]));
await press(t.addRow);
same("its bar adds to that table", await grid(), [["A", "B"], ["1", "2"], ["C", "D"], ["3", "4"], ["", ""]]);

const WIDE = `| ${Array.from({ length: 12 }, (_, i) => `Supercalifragilistic${i + 1}`).join(" | ")} |
| ${Array.from({ length: 12 }, () => "---").join(" | ")} |
| ${Array.from({ length: 12 }, (_, i) => `expialidocious${i + 1}`).join(" | ")} |
`;
await open(WIDE);
await caret(2, 1);
const scroller = page.locator(".milkdown .dk-table-scroller");
const widths = await scroller.evaluate((el) => [el.scrollWidth, el.clientWidth]);
t = await tools();
step("a table wider than the page has no column bar while its end is out of sight", widths[0] > widths[1] && shown(t).join() === "1,1,false,true", JSON.stringify([widths, shown(t)]));
await scroller.evaluate((el) => {
  el.scrollLeft = el.scrollWidth;
});
t = await tools();
box = await scroller.boundingBox();
step("scrolled to its end, the bar is there and the grip of a column out of sight is not", shown(t).join() === "0,1,true,true", JSON.stringify(shown(t)));
step("…the row's grip and the bottom bar inside what shows", !!t.rows[0] && near(t.rows[0].x, box.x) && near(t.addRow.left, box.x) && near(t.addRow.w, box.width, 3), JSON.stringify([t.rows, t.addRow, box]));

/* ---------- A grip dragged ---------- */

await open();
await cell(2, 1).click();
table = await page.locator(".milkdown .dk-table table").boundingBox();
g = await gripOf("column", 1);
box = await cell(1, 3).boundingBox();
await page.mouse.move(g.x, g.y);
await page.mouse.down();
await page.mouse.move(g.x + 12, g.y, { steps: 3 });
await page.mouse.move(box.x + box.width - 4, g.y, { steps: 6 });
t = await tools();
step("a column dragged by its grip is selected, and a line shows where it would land", (await picked()) === "1.1 2.1 3.1" && !!t.drop && near(t.drop.x, table.x + table.width, 3) && near(t.drop.h, table.height), JSON.stringify(t.drop));
await page.mouse.up();
await sleep(180);
same("…and it lands there, selected", [(await grid())[0], await picked()], [["Role", "Location", "Name"], "1.3 2.3 3.3"]);
await undo();
same("a drag is one undo step", await grid(), START);

await cell(2, 1).click();
g = await gripOf("column", 1);
await page.mouse.move(g.x, g.y);
await page.mouse.down();
await page.mouse.move(box.x + box.width - 4, g.y, { steps: 6 });
await key("Escape");
t = await tools();
await page.mouse.up();
await sleep(150);
same("Esc during a drag calls it off", [await grid(), !!t.drop], [START, false]);

await open();
await cell(2, 1).click();
table = await page.locator(".milkdown .dk-table table").boundingBox();
g = await gripOf("row", 2);
box = await cell(3, 1).boundingBox();
await page.mouse.move(g.x, g.y);
await page.mouse.down();
await page.mouse.move(g.x, g.y + 12, { steps: 3 });
await page.mouse.move(g.x, box.y + box.height - 3, { steps: 6 });
await page.mouse.up();
await sleep(180);
same("a row dragged by its grip lands where it is dropped, selected", [await grid(), await picked()], [[START[0], START[2], START[1]], "3.1 3.2 3.3"]);
g = await gripOf("row", 3);
await page.mouse.move(g.x, g.y);
await page.mouse.down();
await page.mouse.move(g.x, g.y - 12, { steps: 3 });
await page.mouse.move(g.x, table.y - 30, { steps: 6 });
await page.mouse.up();
await sleep(180);
same("dragged above the header, it lands under it", await grid(), START);
await cell(1, 1).click();
g = await gripOf("row", 1);
await page.mouse.move(g.x, g.y);
await page.mouse.down();
await page.mouse.move(g.x, table.y + table.height - 4, { steps: 6 });
t = await tools();
await page.mouse.up();
await sleep(180);
same("the header row is not dragged anywhere", [await grid(), !!t.drop], [START, false]);

/* ---------- Keys ---------- */

await open();
await cell(2, 2).click();
// The editor reads where a click put the caret a moment after it.
await sleep(150);
await key("Escape");
same("Esc selects the cell the caret is in", await picked(), "2.2");
await key("ArrowRight");
same("an arrow then moves to the next cell", await picked(), "2.3");
await key("ArrowDown");
same("…and Down to the one below", await picked(), "3.3");
await type("W");
same("typing replaces what the cell held", (await grid())[2], ["Grace", "Admiral", "W"]);

await open();
await cell(2, 2).click();
await cell(2, 2).click({ button: "right" });
await sleep(200);
await page.locator("h1").click();
await caret(2, 2);
await key("Escape");
same("Esc selects the cell at once after a menu was closed by a press elsewhere", [await menu(), await picked()], [null, "2.2"]);
await columnMenu(2);
await type("x");
same("a key while a menu is open puts the menu away", await menu(), null);

await open();
await caret(2, 2);
await key(`${MOD}+Alt+ArrowDown`);
same("Cmd+Option+Down adds a row below", await grid(), [START[0], START[1], EMPTY, START[2]]);
await type("b");
same("…the caret in it, in the same column", (await grid())[2], ["", "b", ""]);
await undo(2);
await caret(2, 2);
await key(`${MOD}+Alt+ArrowUp`);
same("Cmd+Option+Up adds one above", await grid(), [START[0], EMPTY, START[1], START[2]]);
await undo();
await caret(1, 2);
await key(`${MOD}+Alt+ArrowUp`);
at = await where();
step("…but nothing above the header, and the caret stays", JSON.stringify(await grid()) === JSON.stringify(START) && at.cell === "Role" && at.collapsed, JSON.stringify(at));
await caret(2, 2, 3);
await key("Alt+Shift+ArrowDown");
same("Option+Shift+Down moves the row down", await grid(), [START[0], START[2], START[1]]);
await type("X");
same("…the caret where it was in the text", (await grid())[2], ["Ada", "EngXineer", "London"]);
await undo(2);
same("undo takes back the typing and the move", await grid(), START);
await caret(3, 1);
await key("Alt+Shift+ArrowUp");
same("Option+Shift+Up moves it up", await grid(), [START[0], START[2], START[1]]);
await key("Alt+Shift+ArrowUp");
at = await where();
step("…and not above the header", JSON.stringify(await grid()) === JSON.stringify([START[0], START[2], START[1]]) && at.cell === "Grace" && at.collapsed, JSON.stringify(at));
await undo();
await drag(cell(2, 2), cell(3, 2));
await key("Alt+Shift+ArrowUp");
same("the first row under the header stays, with rows selected too", await grid(), START);
await open();
await caret(2, 2);
await key(`${MOD}+Shift+Backspace`);
same("Cmd+Shift+Delete removes the row", await grid(), [START[0], START[2]]);
await key(`${MOD}+Shift+Backspace`);
same("…but not the last one under the header, nor its text", await grid(), [START[0], START[2]]);
await caret(1, 1);
await key(`${MOD}+Shift+Backspace`);
same("…nor the header", await grid(), [START[0], START[2]]);
await undo();
same("undo brings the row back", await grid(), START);
text = await md();
step("after all of it the note around the table is as it was", /^# Table cells harness\n\nAbove the table\.\n\n\| Name/.test(text) && text.endsWith("\n\nBelow the table.\n"), text);

/* ---------- The whole table ---------- */

await open();
await cell(2, 2).hover();
await sleep(400);
box = await page.locator(".milkdown-block-handle .operation-item").nth(1).boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
await sleep(80);
await page.mouse.up();
await sleep(150);
same("the handle in the margin selects the table whole, with no grips", [await page.locator(".dk-table.ProseMirror-selectednode").count(), (await tools()).columns.length], [1, 0]);
await key("Backspace");
text = await md();
step("…and Delete removes it, and nothing else", (await where()).tables === 0 && /Above the table\.\n\nBelow the table\./.test(text), text);
await undo();
same("one undo brings it back", await grid(), START);
await cell(2, 2).click();
await sleep(150);
await key(`${MOD}+a`, 2);
same("Cmd+A twice in a cell selects every cell", (await where()).cells, 9);
await key("Backspace");
same("Delete empties them", await grid(), [EMPTY, EMPTY, EMPTY]);
await key("Backspace");
same("…and again removes the table", (await where()).tables, 0);

/* ---------- A note that cannot be edited ---------- */

await open(undefined, "?ro=1");
await cell(2, 2).click();
await cell(3, 3).hover();
same("read-only: no grips and no bars", shown(await tools()), [0, 0, false, false]);
await cell(2, 2).click({ button: "right" });
await sleep(200);
same("read-only: no table menu", await menu(), null);
await caret(2, 2);
await key(`${MOD}+Alt+ArrowDown`);
await key("Alt+Shift+ArrowDown");
same("read-only: the row keys change nothing", await grid(), START);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
