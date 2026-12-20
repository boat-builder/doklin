// Drives a table's colours (src/tableColour.ts, src/tableMarkdown.ts,
// src/tableTints.ts, the Colour panel of src/TableMenu.tsx and its commands
// in src/tableCommands.ts) against the real Editor: the comments read out of
// the cells and written back, what each cell is tinted with, the panel in
// the row's, the column's and the cell's menus, what a choice does to the
// colours it lies over, colours going with a row, a column and copied
// cells, a read-only note, and a table shown as a sheet.
// What a table's markdown comes to is what a public page and the iPhone's
// reader make of it too: table-colour-fixture.json holds all three to it.
// Needs the repo-root vite dev server (port 1420, or PORT). ENGINE=webkit
// runs it in the engine the apps have; the default is Chromium.
import { chromium, webkit } from "playwright";
import { existsSync, readFileSync } from "node:fs";

const FIXTURE = JSON.parse(readFileSync(new URL("./table-colour-fixture.json", import.meta.url), "utf8"));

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

const ORIGIN = `http://localhost:${process.env.PORT ?? 1420}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROWS = ".milkdown .dk-table table tbody tr";
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const NOTE = "application/x-doklin-note";

async function open(doc, { page: name = "table-cells", query = "" } = {}) {
  await page.goto("about:blank");
  await page.goto(`${ORIGIN}/verify-harness/${name}.html${query || "?"}#${encodeURIComponent(doc)}`);
  await page.waitForSelector(ROWS, { timeout: 20000 });
  await sleep(300);
}
// The editor reports its text a moment after the last change.
const md = async () => {
  await sleep(450);
  return page.evaluate(() => window.__md);
};
// A table's lines of the markdown as cells, the line under the header left
// out: what each cell says, however the columns are padded.
const said = (markdown, table = 0) => {
  const tables = [];
  let current = null;
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) {
      current = null;
      continue;
    }
    if (!current) tables.push((current = []));
    const cells = line.slice(1, line.lastIndexOf("|")).split("|").map((cell) => cell.trim());
    if (!cells.every((cell) => /^:?-+:?$/.test(cell))) current.push(cells);
  }
  return tables[table] ?? null;
};
const cell = (r, c) => page.locator(`${ROWS}:nth-child(${r}) > :nth-child(${c})`);
// A caret at the end of a cell's text, without a click.
const caret = (r, c) =>
  page.evaluate(
    ({ rows, r, c }) => {
      const p = document.querySelector(`${rows}:nth-child(${r}) > :nth-child(${c}) p`);
      const text = p.firstChild && p.firstChild.nodeType === 3 ? p.firstChild : p;
      const range = document.createRange();
      range.setStart(text, text.nodeType === 3 ? text.length : 0);
      range.collapse(true);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.querySelector(".milkdown .ProseMirror").focus();
    },
    { rows: ROWS, r, c },
  ).then(() => sleep(150));
const key = async (k, n = 1) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(k);
    await sleep(60);
  }
};
const undo = (n = 1) => key(`${MOD}+z`, n);

// What every cell of a table is tinted with, by the palette's names: "-"
// for none, "stripe" for a stripe. A tint is the cell's background image,
// and its name is the token that image is made of.
const look = (table = 0, rows = ".dk-table table tbody tr") =>
  page.evaluate(
    ({ table, rows }) => {
      const host = document.querySelector(".milkdown");
      const probe = host.appendChild(document.createElement("div"));
      const names = new Map();
      for (const name of ["stripe", "grey", "red", "orange", "yellow", "green", "teal", "purple", "pink"]) {
        probe.style.backgroundImage = `linear-gradient(var(--table-${name}), var(--table-${name}))`;
        names.set(getComputedStyle(probe).backgroundImage, name);
      }
      probe.remove();
      const block = document.querySelectorAll(".milkdown .dk-table")[table];
      const selector = rows.replace(".dk-table ", "");
      return [...block.querySelectorAll(selector)].map((tr) =>
        [...tr.children]
          .map((el) => {
            const image = getComputedStyle(el).backgroundImage;
            return image === "none" ? "-" : (names.get(image) ?? image);
          })
          .join(" "),
      );
    },
    { table, rows },
  );
// What the editor's own elements say of colour: the table's stripes, each
// row's colour, and each cell's own and (a header cell's) its column's.
const marks = (table = 0) =>
  page.evaluate((table) => {
    const block = document.querySelectorAll(".milkdown .dk-table")[table];
    return {
      striped: block.hasAttribute("data-striped"),
      rows: [...block.querySelectorAll("table tbody tr")].map((tr) => tr.getAttribute("data-colour") ?? "-").join(" "),
      cells: [...block.querySelectorAll("table tbody tr")].map((tr) => [...tr.children].map((el) => el.getAttribute("data-colour") ?? "-").join(" ")),
      columns: [...block.querySelectorAll("table tbody tr:first-child > *")].map((el) => el.getAttribute("data-column") ?? "-").join(" "),
    };
  }, table);

// The grips: each that shows, with its middle.
const grips = async (axis) => {
  await sleep(120);
  return page.evaluate((axis) => {
    const seen = (el) => !el.hidden && getComputedStyle(el).display !== "none";
    return [...document.querySelectorAll(`.table-tools .table-grip.is-${axis}`)].filter(seen).map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
  }, axis);
};
const gripOf = async (axis, n) => {
  const box = await (axis === "column" ? cell(1, n) : cell(n, 1)).boundingBox();
  const on = (g) => (axis === "column" ? g.x > box.x && g.x < box.x + box.width : g.y > box.y && g.y < box.y + box.height);
  return (await grips(axis)).find(on) ?? null;
};
const press = async (point, options = {}) => {
  if (!point) {
    step("there is something to press", false);
    return;
  }
  await page.mouse.click(point.x, point.y, options);
  await sleep(180);
};
const rowMenu = async (n) => {
  await caret(n, 1);
  await press(await gripOf("row", n), { button: "right" });
};
const columnMenu = async (n, row = 2) => {
  await caret(row, n);
  await press(await gripOf("column", n), { button: "right" });
};
const cellMenu = async (r, c) => {
  await cell(r, c).click({ button: "right" });
  await sleep(200);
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
const entry = (label) =>
  page.evaluateHandle(
    (label) =>
      [...document.querySelectorAll(".tree-context-menu .sidebar-menu-item, .tree-context-menu .sidebar-menu-choice")].find(
        (el) => (el.getAttribute("aria-label") ?? el.firstChild.textContent) === label && !el.disabled,
      ) ?? null,
    label,
  );
const pick = async (label) => {
  const el = (await entry(label)).asElement();
  if (!el) {
    step(`the menu offers "${label}"`, false, JSON.stringify(await menu()));
    return;
  }
  await el.click();
  await sleep(200);
};
// The Colour panel of the open menu, shown as the pointer comes to its
// entry: its title, its swatches (the chosen one in brackets) and its switch.
const panel = async () => {
  const el = (await entry("Colour")).asElement();
  if (!el) {
    step('the menu offers "Colour"', false, JSON.stringify(await menu()));
    return null;
  }
  await el.hover();
  await sleep(250);
  return page.evaluate(() => {
    const root = document.querySelector(".table-tints");
    if (!root) return null;
    return {
      title: root.querySelector(".table-tints-title").textContent,
      tints: [...root.querySelectorAll(".table-tint")]
        .map((el) => (el.getAttribute("aria-pressed") === "true" ? `(${el.getAttribute("aria-label")})` : el.getAttribute("aria-label")))
        .join(" "),
      stripes: root.querySelector(".switch").getAttribute("aria-checked") === "true",
    };
  });
};
const tint = async (label) => {
  await page.locator(`.table-tint[aria-label="${label}"]`).click();
  await sleep(250);
};
const stripes = async () => {
  await page.locator(".switch").click();
  await sleep(250);
};
const tinting = () => page.evaluate(() => document.querySelector(".milkdown").classList.contains("is-tinting"));
const closeMenu = async () => {
  await key("Escape");
  await sleep(120);
};
// A copy or a paste of the editor's, as the clipboard event it is.
const copy = () =>
  page.evaluate((type) => {
    const data = new DataTransfer();
    document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    window.__copied = data;
    return { text: data.getData("text/plain"), html: data.getData("text/html"), note: data.getData(type) };
  }, NOTE);
const paste = async () => {
  await page.evaluate(() => {
    document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: window.__copied, bubbles: true, cancelable: true }));
  });
  await sleep(250);
};
const select = async (from, to) => {
  await cell(...from).click();
  await page.keyboard.down("Shift");
  await cell(...to).click();
  await page.keyboard.up("Shift");
  await sleep(150);
};

/* ---------- What every reader makes of the markdown ---------- */

// Each cell's words, a line break in one shown as ⏎.
const words = () =>
  page.evaluate((rows) => {
    const text = (el) => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll(".ProseMirror-trailingBreak, .column-resize-handle").forEach((n) => n.remove());
      copy.querySelectorAll("br").forEach((br) => br.replaceWith("⏎"));
      return copy.textContent;
    };
    return [...document.querySelectorAll(rows)].map((tr) => [...tr.children].map(text));
  }, ROWS);
for (const one of FIXTURE.cases) {
  await open(`Above the table.\n\n${one.markdown}\n\nBelow the table.\n`);
  same(`the fixture, ${one.name}: what each cell is drawn in`, await look(), one.drawn);
  if (one.text) same(`the fixture, ${one.name}: what each cell reads`, await words(), one.text);
}

/* ---------- Read and drawn ---------- */

// Every way a colour can be said, a few it cannot, and one of each kind
// lying over another.
const SAID = `# Colour

Above the table.

| Task <!-- table: striped --> | Owner | Status <!-- column: yellow --> | Due |
| --- | --- | --- | --- |
| Pricing page copy | Maya | In review | 12 Dec |
| Onboarding emails | Jonas | Drafting | 15 Dec |
| Billing migration <!-- row: red --> | Priya | At risk | 19 Dec |
| Help centre articles | Sam | Done <!-- cell: green --> | 5 Dec |
| Launch post | Maya <!--ROW:Gray--> | <!-- cell: pink --> Not started | 20 Dec |
| Seven <!-- row: blue --> | a <!-- table: striped --> | b | c <!-- column: red --> |

Below the table.
`;
await open(SAID);
same("the comments are out of the cells' text", (await page.locator(`${ROWS}:nth-child(-n+6)`).allTextContents()).join("/"), [
  "TaskOwnerStatusDue",
  "Pricing page copyMayaIn review12 Dec",
  "Onboarding emailsJonasDrafting15 Dec",
  "Billing migrationPriyaAt risk19 Dec",
  "Help centre articlesSamDone5 Dec",
  "Launch postMayaNot started20 Dec",
].join("/"));
same("the table, its rows and its cells say what the comments said", await marks(), {
  striped: true,
  rows: "- - - red - grey -",
  cells: ["- - - -", "- - - -", "- - - -", "- - - -", "- - green -", "- - pink -", "- - - -"],
  columns: "- - yellow -",
});
// A cell's own over its row's, a row's over its column's, any over a stripe;
// a column's colour is its header cell's too; stripes are every second row
// under the header, from the second.
const DRAWN = [
  "- - yellow -",
  "- - yellow -",
  "stripe stripe yellow stripe",
  "red red red red",
  "stripe stripe green stripe",
  "grey grey pink grey",
  "stripe stripe yellow stripe",
];
same("each cell is tinted by the narrowest colour said of it", await look(), DRAWN);
// The row whose comments are spelled oddly is edited: it is written with
// each colour in its place and one spelling; the rows nobody edited as the
// file has them (src/asWritten.ts).
await caret(6, 4);
await page.keyboard.type("x");
const WRITTEN = [
  ["Task <!-- table: striped -->", "Owner", "Status <!-- column: yellow -->", "Due"],
  ["Pricing page copy", "Maya", "In review", "12 Dec"],
  ["Onboarding emails", "Jonas", "Drafting", "15 Dec"],
  ["Billing migration <!-- row: red -->", "Priya", "At risk", "19 Dec"],
  ["Help centre articles", "Sam", "Done <!-- cell: green -->", "5 Dec"],
  ["Launch post <!-- row: grey -->", "Maya", "Not started <!-- cell: pink -->", "20 Decx"],
  ["Seven <!-- row: blue -->", "a <!-- table: striped -->", "b", "c <!-- column: red -->"],
];
same("an edited row is written back each colour in its place and one spelling; what is no colour stays text", said(await md()), WRITTEN);

/* ---------- The panel ---------- */

const ALL = "None Grey Red Orange Yellow Green Teal Purple Pink";
const chosen = (label) => ALL.replace(new RegExp(`\\b${label}\\b`), `(${label})`);

await rowMenu(3);
same("a row's menu has Colour between what changes it and what removes it", (await menu()).slice(-3), ["Colour", "Clear contents", "Delete row"]);
same("the panel: a row with no colour", await panel(), { title: "Row colour", tints: chosen("None"), stripes: true });
same("the selection's wash is off while the panel is open", await tinting(), true);
await tint("Teal");
same("a colour chosen closes the menu", [await menu(), await tinting()], [null, false]);
same("the row is teal", (await look())[2], "teal teal teal teal");
same("and says so at the end of its first cell", said(await md())[2][0], "Onboarding emails <!-- row: teal -->");
await undo();
same("one undo takes the colour off", [(await look())[2], said(await md())[2][0]], [DRAWN[2], "Onboarding emails"]);

await rowMenu(4);
same("the panel: a red row", (await panel()).tints, chosen("Red"));
await tint("None");
same("None takes a row's colour off", [(await look())[3], said(await md())[3][0]], ["- - yellow -", "Billing migration"]);
await undo();

// The last choice shows: a row's colour takes its cells' own off.
await rowMenu(5);
await panel();
await tint("Purple");
same("a row coloured shows over all of it", [(await look())[4], said(await md())[4]], ["purple purple purple purple", ["Help centre articles <!-- row: purple -->", "Sam", "Done", "5 Dec"]]);
await undo();
same("and one undo brings its cell's own back", (await look())[4], DRAWN[4]);

await rowMenu(1);
await panel();
await tint("Orange");
same("the header row takes a colour as any row", [(await look())[0], said(await md())[0][0]], ["orange orange orange orange", "Task <!-- table: striped --> <!-- row: orange -->"]);
await undo();

await columnMenu(2);
same("the panel: a column with no colour", await panel(), { title: "Column colour", tints: chosen("None"), stripes: true });
await tint("Orange");
// Where a row's colour lies over the column, the cell says the column's
// colour itself: what was chosen last is what shows.
same("a column coloured shows down all of it", (await look()).map((row) => row.split(" ")[1]).join(" "), "orange orange orange orange orange orange orange");
same("its header cell says it, and so does a cell a row's colour lay over", said(await md()).map((row) => row[1]), [
  "Owner <!-- column: orange -->",
  "Maya",
  "Jonas",
  "Priya <!-- cell: orange -->",
  "Sam",
  "Maya <!-- cell: orange -->",
  "a <!-- table: striped -->",
]);
await undo();
same("one undo takes a column's colour off", await look(), DRAWN);

await columnMenu(3);
same("the panel: a yellow column", (await panel()).tints, chosen("Yellow"));
await tint("None");
// None is a choice as any colour is: the column's cells say none of their
// own after it. A row's colour is the row's, and still shows.
same("None takes a column's colour off, and its cells' own", (await look()).map((row) => row.split(" ")[2]).join(" "), "- - stripe red stripe grey stripe");
await undo();

await cellMenu(2, 2);
same("the panel: a cell with no colour", await panel(), { title: "Cell colour", tints: chosen("None"), stripes: true });
await tint("Pink");
same("a cell coloured", [(await look())[1], said(await md())[1][1]], ["- pink yellow -", "Maya <!-- cell: pink -->"]);
await undo();
await cellMenu(5, 3);
same("the panel: a green cell", (await panel()).tints, chosen("Green"));
await closeMenu();
await select([2, 1], [3, 2]);
await cellMenu(3, 2);
await panel();
await tint("Green");
same("selected cells are coloured together", (await look()).slice(1, 3), ["green green yellow -", "green green yellow stripe"]);
await undo();
same("in one step", await look(), DRAWN);

await rowMenu(2);
await panel();
await stripes();
same("the switch turns the stripes off", [(await marks()).striped, (await look())[2], said(await md())[0][0]], [false, "- - yellow -", "Task"]);
await rowMenu(2);
same("and shows that it did", (await panel()).stripes, false);
await stripes();
same("and on again", [(await marks()).striped, await look(), said(await md())[0][0]], [true, DRAWN, "Task <!-- table: striped -->"]);

/* ---------- A colour goes with what it colours ---------- */

await rowMenu(4);
await pick("Move up");
same("a row moved keeps its colour", [(await marks()).rows, said(await md())[2][0]], ["- - red - - grey -", "Billing migration <!-- row: red -->"]);
await undo();
await rowMenu(4);
await pick("Duplicate");
same("a row's copy is coloured as it is", (await marks()).rows, "- - - red red - grey -");
await undo();
await columnMenu(3);
await pick("Move left");
same("a column moved keeps its colour and its cells' own", [(await marks()).columns, (await look())[4]], ["- yellow - -", "stripe green stripe stripe"]);
await undo();
await columnMenu(3);
await pick("Duplicate");
same("a column's copy is coloured as it is", (await marks()).columns, "- - yellow yellow -");
await undo();
await columnMenu(1);
await pick("Sort A to Z");
same("rows sorted keep their colours", [(await marks()).rows, said(await md()).map((row) => row[0])], [
  "- red - grey - - -",
  [
    "Task <!-- table: striped -->",
    "Billing migration <!-- row: red -->",
    "Help centre articles",
    "Launch post <!-- row: grey -->",
    "Onboarding emails",
    "Pricing page copy",
    "Seven <!-- row: blue -->",
  ],
]);
await undo();
await columnMenu(3);
await pick("Delete column");
same("a column deleted takes its colour with it", [(await marks()).columns, (await look())[1]], ["- - -", "- - -"]);
await undo();
same("and comes back with it", await look(), DRAWN);

/* ---------- Copied cells ---------- */

await select([4, 1], [5, 3]);
const copied = await copy();
// Cells copied say the colours they showed: their own, their rows', their
// columns' and the stripes.
same("copied cells say their colours in the markdown", said(JSON.parse(copied.note).md), [
  ["Billing migration <!-- table: striped --> <!-- row: red -->", "Priya", "At risk <!-- column: yellow -->"],
  ["Help centre articles", "Sam", "Done <!-- cell: green -->"],
]);
same("the text is that markdown", copied.text, JSON.parse(copied.note).md.trim());
step("the table for other apps has no colour in it", !/colour|background|<!--/.test(copied.html), copied.html);
await select([2, 1], [2, 2]);
await paste();
same("pasted into cells they fill them, and the table's colours stay", [said(await md()).slice(1, 3), await look()], [
  [
    ["Billing migration", "Priya", "At risk", "12 Dec"],
    ["Help centre articles", "Sam", "Done", "15 Dec"],
  ],
  DRAWN,
]);
await undo();
await page.locator(".milkdown .ProseMirror > p", { hasText: "Below the table." }).click();
await key("End");
await key("Enter");
await paste();
same("pasted into the note they are a table coloured as they were", [await marks(1), await look(1)], [
  { striped: true, rows: "red -", cells: ["- - -", "- - green"], columns: "- - yellow" },
  ["red red red", "- - green"],
]);

/* ---------- Read-only ---------- */

await open(SAID, { query: "?ro=1" });
same("a note that cannot be changed shows its colours", await look(), DRAWN);

/* ---------- As a sheet, and the header that stays ---------- */

const many = Array.from({ length: 60 }, (_, i) => `| Row ${i + 1}${i === 2 ? " <!-- row: red -->" : ""} | Maya | ${i === 4 ? "Done <!-- cell: green -->" : "In review"} | ${i + 1} Dec |`);
const LONG = `# Colour

## Tasks

| Task <!-- table: striped --> | Owner | Status <!-- column: yellow --> | Due |
| --- | --- | --- | --- |
${many.join("\n")}

Below the table.
`;
const LONG_DRAWN = ["- - yellow -", "- - yellow -", "stripe stripe yellow stripe", "red red red red", "stripe stripe yellow stripe", "- - green -"];
await open(LONG, { page: "sheet" });
same("a long table is tinted row by row as it is drawn", (await look()).slice(0, 6), LONG_DRAWN);
await page.evaluate(() => document.querySelector(".editor-wrap").scrollTo(0, 900));
await sleep(400);
same("the header row that stays in view is tinted as the table's own", await look(0, ".dk-table .dk-table-head-row"), ["- - yellow -"]);
await page.evaluate(() => document.querySelector(".editor-wrap").scrollTo(0, 0));
await sleep(300);
await cell(2, 2).click();
await key(`${MOD}+Alt+Enter`);
await sleep(600);
same("the sheet shows", await page.evaluate(() => !!document.querySelector(".milkdown .ProseMirror.dk-sheet-on")), true);
same("a sheet's cells are tinted as the note's", (await look()).slice(0, 6), LONG_DRAWN);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
