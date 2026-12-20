// Drives a table in the iPhone's editor (src/ios-editor/: the page the app's
// web view shows) as a finger and the app's bar do: the table drawn as the
// Mac draws it, with the widths the note was saved with; the grips under a
// finger; the keys of the bar over the keyboard; the panel in the
// keyboard's place (src/ios-editor/tableBar.ts); a new table. The app's
// side of the bridge is stood in for: what the page says is read from
// `window.doklinMessages`, what the app would say is called on
// `window.doklin`, and a panel sent takes the keyboard's place as it does
// in the app (the page loses the keys). Last, an iPad with a keyboard:
// the page shows a table as a sheet (src/ios-editor/sheet.ts), under a bar
// the app draws from what the page sends it. Needs the repo-root vite dev
// server (port 1420, or PORT). ENGINE=webkit runs it in the engine the
// iPhone has; the default is Chromium.
//
// What the page says of a table is what the app reads
// (ios/DoklinKit: TableEditing.swift, whose tests read
// table-bridge-fixture.json): four things it says here are held to that
// file. FIXTURE=write writes the file from what the page says instead,
// after a change to both sides.
import { chromium, webkit } from "playwright";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? " — " + detail : ""}`);
};
const same = (name, got, want) => step(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const FIXTURE = new URL("./table-bridge-fixture.json", import.meta.url);
const WRITE_FIXTURE = process.env.FIXTURE === "write";
const fixture = WRITE_FIXTURE ? {} : JSON.parse(readFileSync(FIXTURE, "utf8"));
/** A thing the page said, held to what the app's side is tested with. */
const bridge = (key, got) => {
  if (WRITE_FIXTURE) fixture[key] = got;
  else same(`the app's side reads what the page says here (table-bridge-fixture.json, ${key})`, got, fixture[key]);
};

const WEBKIT = process.env.ENGINE === "webkit";
const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROMIUM ?? (existsSync(RUNNER_CHROMIUM) ? RUNNER_CHROMIUM : undefined);
const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });

const ORIGIN = `http://localhost:${process.env.PORT ?? 1420}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROWS = ".milkdown .dk-table table tbody tr";
const WIDE = 390;

const PLAN = `Everything that has to be ready before the launch.

| Task | Owner | Status | Due | Notes |
| --- | --- | --- | --- | --- |
| Pricing page copy | Maya | In review | 12 Dec | Waiting on legal |
| Onboarding emails | Jonas | Drafting | 15 Dec | Three of five written |
| Billing migration | Priya | At risk | 19 Dec | Blocked on the invoice export |

After the table.
`;

let page;
let context;
/** The page with a note, in a phone of its own (or a screen of another
 *  `size`): `meta` is the note's sidecar, as the app hands it over. */
async function open(markdown, meta = null, size = { width: WIDE, height: 844 }) {
  await context?.close();
  context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: WEBKIT ? true : undefined });
  page = await context.newPage();
  page.on("pageerror", (e) => {
    console.log("PAGEERROR:", e.message);
    step("no page error", false, e.message);
  });
  await page.addInitScript(() => {
    window.doklinMessages = [];
    // The app: a panel comes up in the keyboard's place, so the keyboard
    // goes (NoteEditor.swift blurs the page).
    window.doklinMessages.push = function (message) {
      if (message.kind === "tablePanel" && message.panel) setTimeout(() => window.doklin.blur(), 0);
      return Array.prototype.push.call(this, message);
    };
  });
  await page.goto(`${ORIGIN}/src/ios-editor/index.html`);
  await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"), null, { timeout: 60000 });
  await page.evaluate(
    ({ markdown, meta }) =>
      window.doklin.load({
        markdown,
        base: null,
        meta,
        note: "Library/plan.md",
        name: "Launch plan",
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
    { markdown, meta },
  );
  await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "loaded"), null, { timeout: 60000 });
  await sleep(400);
}

const cell = (r, c) => page.locator(`${ROWS}:nth-child(${r}) > :nth-child(${c})`);
const grid = () =>
  page.evaluate((rows) => {
    const text = (el) => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll(".ProseMirror-trailingBreak, .column-resize-handle").forEach((n) => n.remove());
      copy.querySelectorAll("br").forEach((br) => br.replaceWith("⏎"));
      return copy.textContent;
    };
    return [...document.querySelectorAll(rows)].map((tr) => [...tr.children].map(text));
  }, ROWS);
const column = async (c) => (await grid()).map((row) => row[c]);
/** The last of the page's messages of a kind. */
const last = (kind) => page.evaluate((kind) => window.doklinMessages.filter((m) => m.kind === kind).at(-1) ?? null, kind);
const count = (kind) => page.evaluate((kind) => window.doklinMessages.filter((m) => m.kind === kind).length, kind);
/** The page's word on the selection, once it has said it (a frame late). */
const selection = async () => {
  await sleep(120);
  return last("selection");
};
const panel = async () => {
  await sleep(120);
  return (await last("tablePanel"))?.panel ?? null;
};
const command = async (name) => {
  await page.evaluate((name) => window.doklin.command(name), name);
  await sleep(150);
};
const run = async (part, name) => {
  const text = await page.evaluate(([part, name]) => window.doklin.tableRun(part, name), [part, name]);
  await sleep(150);
  return text;
};
const written = () => page.evaluate(() => window.doklin.markdown());
const type = (text) => page.keyboard.type(text);
const box = (selector) =>
  page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el || el.hidden) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, selector);
const GRIP = { column: ".table-grip.is-column:not([hidden])", row: ".table-grip.is-row:not([hidden])" };
const tapGrip = async (axis) => {
  await page.locator(GRIP[axis]).first().tap();
  await sleep(200);
};
/** A finger put on a grip and moved: the pointer events a touch makes. */
const dragGrip = (axis, by, drop = true) =>
  page.evaluate(
    async ([selector, by, drop]) => {
      const grip = document.querySelector(selector);
      const r = grip.getBoundingClientRect();
      const from = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const at = (type, x, y, target) =>
        target.dispatchEvent(
          new PointerEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true }),
        );
      at("pointerdown", from.x, from.y, grip);
      const steps = 6;
      for (let i = 1; i <= steps; i++) {
        at("pointermove", from.x + (by.x * i) / steps, from.y + (by.y * i) / steps, window);
        await new Promise((r) => requestAnimationFrame(r));
      }
      if (drop) at("pointerup", from.x + by.x, from.y + by.y, window);
      await new Promise((r) => requestAnimationFrame(r));
    },
    [GRIP[axis], by, drop],
  );
const selected = () =>
  page.evaluate((rows) => {
    const all = [...document.querySelectorAll(rows)];
    const cells = all.flatMap((tr, r) => [...tr.children].flatMap((el, c) => (el.classList.contains("selectedCell") ? [[r, c]] : [])));
    return { cells: cells.length, rows: [...new Set(cells.map((it) => it[0]))], columns: [...new Set(cells.map((it) => it[1]))] };
  }, ROWS);
const names = (entries) => entries.map((it) => it.name);
/** Whether the note has the keys. */
const hasKeys = () => page.evaluate(() => !!document.activeElement?.classList.contains("ProseMirror"));

/* ---------- Drawn as the Mac draws it ---------- */

await open(PLAN);
let look = await page.evaluate(() => {
  const block = document.querySelector(".milkdown .dk-table");
  const room = block.querySelector(".dk-table-room").getBoundingClientRect();
  const table = block.querySelector("table");
  const scroller = block.querySelector(".dk-table-scroller");
  const cellStyle = getComputedStyle(table.querySelector("td"));
  return {
    left: block.getBoundingClientRect().left,
    room: [room.left, room.right],
    wide: table.getBoundingClientRect().width,
    scrolls: scroller.scrollWidth > scroller.clientWidth,
    page: document.documentElement.scrollWidth,
    row: getComputedStyle(table.querySelector("tr")).display,
    whole: [...table.querySelectorAll("td")].every((td) => td.scrollWidth <= td.clientWidth + 1 && td.getBoundingClientRect().height < 45),
    more: block.querySelector(".dk-table-over")?.className ?? "",
    padding: cellStyle.padding,
    size: cellStyle.fontSize,
  };
});
step(
  "a wide table keeps to the text's left edge, runs to the screen's right edge and scrolls in its own box",
  look.left === 20 && look.room[0] === 20 && look.room[1] === WIDE && look.wide > WIDE && look.scrolls && look.page <= WIDE,
  JSON.stringify(look),
);
step("every row is a box of its own, and no word is broken to fit", look.row === "grid" && look.whole, JSON.stringify(look));
step("a shadow lies on the edge more of the table is past", /more-after/.test(look.more) && !/more-before/.test(look.more), look.more);
same("a cell is set as the reader sets one", [look.padding, look.size], ["8px 12px", "16px"]);

/* ---------- A finger in a cell: the bar's keys ---------- */

await cell(3, 2).tap();
let said = await selection();
same("a tap in a cell: the app is told where in the table the caret is", said.table, { row: 2, column: 1, rows: 4, columns: 5 });
bridge("at", said.table);
look = await page.evaluate(
  ([columnGrip, rowGrip]) => {
    const table = document.querySelector(".milkdown .dk-table table").getBoundingClientRect();
    const rect = (selector) => {
      const el = document.querySelector(selector);
      if (!el || el.hidden) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    return {
      table: { top: table.top, bottom: table.bottom, left: table.left },
      column: rect(columnGrip),
      row: rect(rowGrip),
      grips: document.querySelectorAll(".table-grip:not([hidden])").length,
      add: rect(".table-add.is-row"),
      addColumn: rect(".table-add.is-column"),
      next: document.querySelector(".milkdown .dk-table").nextElementSibling.getBoundingClientRect().top,
    };
  },
  [GRIP.column, GRIP.row],
);
step(
  "the caret's column has a grip over the table and its row one in the margin, each big enough for a finger",
  look.grips === 2 &&
    look.column &&
    look.row &&
    look.column.bottom <= look.table.top &&
    look.column.width >= 38 &&
    look.row.right <= look.table.left + 0.5 &&
    look.row.left >= 0 &&
    look.row.height >= 36,
  JSON.stringify(look),
);
step(
  "under the table is the bar that adds a row, clear of the text below; no bar adds a column",
  look.add && look.add.top >= look.table.bottom && look.add.height >= 30 && look.add.bottom <= look.next && look.add.right <= WIDE && !look.addColumn,
  JSON.stringify(look),
);

await command("tableNext");
await type("X");
same("Next cell goes to the cell after, and typing replaces what it held", (await grid())[2], ["Onboarding emails", "Jonas", "X", "15 Dec", "Three of five written"]);
await command("tablePrevious");
await type("Y");
same("Previous cell goes to the cell before", (await grid())[2][1], "Y");
await command("tableBreak");
await type("Z");
same("Line break breaks the line in the cell", (await grid())[2][1], "Y⏎Z");
await command("tableAddRow");
await type("new");
same("Add row puts a row under the caret's, and the caret in it", await column(1), ["Owner", "Maya", "Y⏎Z", "new", "Priya"]);
await command("tableAddColumn");
await type("col");
let rows = await grid();
same("Add column puts a column right of the caret's, and the caret in it", [rows[0].length, rows[3][2], rows[0][2], rows[0][3]], [6, "col", "", "Status"]);
said = await selection();
same("the app is told the table grew", said.table, { row: 3, column: 2, rows: 5, columns: 6 });
let text = (await written()).markdown;
step("what a write holds is the table as changed, and the note around it as it was", /\| Y<br>Z\s*\|/.test(text) && text.startsWith("Everything that has") && text.endsWith("\n\nAfter the table.\n"), text);

/* ---------- A grip under a finger: the panel ---------- */

await open(PLAN);
await cell(3, 3).tap();
await sleep(150);
await tapGrip("column");
let shown = await panel();
step(
  "one press of a column's grip selects the column and asks for its panel",
  shown?.shown === "column" && shown.title === "Status column" && (await selected()).cells === 4 && JSON.stringify((await selected()).columns) === "[2]",
  JSON.stringify([shown?.shown, shown?.title, await selected()]),
);
bridge("panel", shown);
same("the panel holds what the Mac's column menu holds", [names(shown.change), names(shown.sort), names(shown.align), names(shown.remove)], [
  ["insert-left", "insert-right", "duplicate", "move-left", "move-right", "fit"],
  ["sort-up", "sort-down"],
  ["align-left", "align-center", "align-right"],
  ["clear", "delete"],
]);
same(
  "what can do nothing is said to be so: a column with no width of its own is as wide as what it holds already",
  shown.change.filter((it) => !it.enabled).map((it) => it.name),
  ["fit"],
);
step("the panel is in the keyboard's place: the note has not the keys, and the grip stays, shown as selected", !(await hasKeys()) && (await page.locator(`${GRIP.column}.is-selected`).count()) === 1);
let sent = await count("tablePanel");
await run("column", "move-right");
same("an entry is run on the column: moved right", (await grid())[0], ["Task", "Owner", "Due", "Status", "Notes"]);
shown = await panel();
step("the panel stays, and is about the column where it is now", shown?.shown === "column" && shown.title === "Status column" && JSON.stringify((await selected()).columns) === "[3]", JSON.stringify([shown?.title, await selected()]));
await run("column", "align-right");
shown = await panel();
same("an alignment chosen is the one shown as chosen", shown.align.filter((it) => it.chosen).map((it) => it.name), ["align-right"]);
step("the app is sent the panel again when what it holds changes, and only then", (await count("tablePanel")) === sent + 1, `${sent} then ${await count("tablePanel")}`);
await run("column", "sort-up");
same("Sort A to Z sorts the rows by the column", await column(3), ["Status", "At risk", "Drafting", "In review"]);
await command("undo");
shown = await panel();
step(
  "Undo with the panel up undoes what the panel did, and the panel stays in the keyboard's place",
  JSON.stringify(await column(3)) === JSON.stringify(["Status", "In review", "Drafting", "At risk"]) && shown?.shown === "column" && !(await hasKeys()),
  JSON.stringify([await column(3), shown?.shown, await hasKeys()]),
);

await page.evaluate(() => window.doklin.tablePanel("row"));
shown = await panel();
step(
  "the panel's Row part: the row of the cell it was opened from is selected",
  shown?.shown === "row" && shown.title === "Row 2" && JSON.stringify((await selected()).rows) === "[2]" && (await selected()).cells === 5,
  JSON.stringify([shown?.title, await selected()]),
);
same("it holds what the Mac's row menu holds", [names(shown.change), names(shown.remove)], [
  ["insert-above", "insert-below", "duplicate", "move-up", "move-down"],
  ["clear", "delete"],
]);
await run("row", "duplicate");
same("Duplicate makes the row again under it", await column(0), ["Task", "Pricing page copy", "Onboarding emails", "Onboarding emails", "Billing migration"]);
await run("row", "delete");
same("Delete row takes it out", await column(0), ["Task", "Pricing page copy", "Onboarding emails", "Billing migration"]);

await page.evaluate(() => window.doklin.tablePanel("table"));
shown = await panel();
step("the panel's Table part says what the table is", shown?.shown === "table" && shown.title === "Table of 3 rows and 5 columns" && names(shown.copy).join() === "copy-markdown,copy-csv" && names(shown.remove).join() === "delete-table", JSON.stringify(shown));
text = await run("table", "copy-csv");
step("a copy is handed to the app as its text", typeof text === "string" && text.startsWith("Task,Owner,Due,Status,Notes\n"), String(text));
text = await run("table", "copy-markdown");
step("as markdown too, with how its columns are aligned", typeof text === "string" && /^\| Task\s*\| Owner/.test(text) && /\| -+: \|/.test(text), String(text));

await page.evaluate(() => window.doklin.focus());
await sleep(200);
look = await page.evaluate(() => ({ cells: document.querySelectorAll(".selectedCell").length, collapsed: getSelection().isCollapsed }));
shown = await panel();
step("the keyboard asked back: the panel goes, the note has the keys and the selection is a caret again", shown === null && look.cells === 0 && look.collapsed && (await hasKeys()), JSON.stringify([shown, look, await hasKeys()]));
await type("!");
rows = await grid();
step("typing then goes into the cell the panel was about, at its end", rows.flat().filter((it) => it.endsWith("!")).length === 1 && rows[1][3].endsWith("!") === false && rows.some((row) => row.some((it) => it.endsWith("!"))), JSON.stringify(rows));

await cell(2, 1).tap();
await sleep(150);
await command("tableMore");
shown = await panel();
step("More asks for the panel of the caret's cell, at its column", shown?.shown === "column" && shown.title === "Task column" && JSON.stringify((await selected()).columns) === "[0]", JSON.stringify([shown?.shown, shown?.title, await selected()]));
await cell(3, 2).tap();
await sleep(250);
shown = await panel();
step("a tap in the note takes the keys back: the panel goes", shown === null && (await selected()).cells === 0, JSON.stringify([shown, await selected()]));

await tapGrip("row");
shown = await panel();
step("one press of a row's grip selects the row and asks for its panel", shown?.shown === "row" && shown.title === "Row 2" && JSON.stringify((await selected()).rows) === "[2]", JSON.stringify([shown?.shown, shown?.title, await selected()]));
await page.evaluate(() => window.doklin.tablePanelClosed());
await sleep(200);
step("put away by the app, the panel's grips go with it", (await page.locator(".table-grip:not([hidden])").count()) === 0 && (await count("tablePanel")) > 0);

await cell(2, 2).tap();
await sleep(150);
await tapGrip("column");
await command("tableNext");
shown = await panel();
await type("N");
step(
  "a key of the bar pressed with the panel up is pressed from the cell the panel was about, and the keyboard is back",
  shown === null && (await hasKeys()) && (await grid())[1][2] === "N" && (await selected()).cells === 0,
  JSON.stringify([shown, await hasKeys(), (await grid())[1], await selected()]),
);

/* ---------- The panel's colours ---------- */

const TINTS = ["tint-none", "tint-grey", "tint-red", "tint-orange", "tint-yellow", "tint-green", "tint-teal", "tint-purple", "tint-pink"];
const tinted = (list) => list.filter((it) => it.chosen).map((it) => it.name);
/** What the table's rows and cells say of colour, as the Mac's do. */
const colours = () =>
  page.evaluate((rows) => {
    const all = [...document.querySelectorAll(rows)];
    return {
      striped: document.querySelector(".milkdown .dk-table").hasAttribute("data-striped"),
      rows: all.map((tr) => tr.getAttribute("data-colour") ?? "-").join(" "),
      columns: [...all[0].children].map((el) => el.getAttribute("data-column") ?? "-").join(" "),
      cells: all.map((tr) => [...tr.children].map((el) => el.getAttribute("data-colour") ?? "-").join(" ")),
    };
  }, ROWS);
await open(PLAN);
await cell(3, 3).tap();
await sleep(150);
await tapGrip("column");
shown = await panel();
same("a column's part has the palette, and None chosen for a column with no colour", [names(shown.tints), shown.tints.map((it) => it.colour), tinted(shown.tints), shown.switches], [
  TINTS,
  [null, "grey", "red", "orange", "yellow", "green", "teal", "purple", "pink"],
  ["tint-none"],
  [],
]);
await run("column", "tint-yellow");
shown = await panel();
same("a colour chosen is the column's, and the one shown as chosen", [(await colours()).columns, tinted(shown.tints), shown.shown], ["- - yellow - -", ["tint-yellow"], "column"]);
await page.evaluate(() => window.doklin.tablePanel("row"));
shown = await panel();
same("a row's part has the palette too", [names(shown.tints), tinted(shown.tints)], [TINTS, ["tint-none"]]);
await run("row", "tint-red");
shown = await panel();
same("a colour chosen is the row's", [(await colours()).rows, tinted(shown.tints)], ["- - red -", ["tint-red"]]);
await page.evaluate(() => window.doklin.tablePanel("cell"));
shown = await panel();
step(
  "the panel's Cell part: the cell it was opened from is selected alone, and it holds colours and nothing else",
  shown?.shown === "cell" &&
    shown.title === "Status column, row 2" &&
    JSON.stringify(await selected()) === JSON.stringify({ cells: 1, rows: [2], columns: [2] }) &&
    JSON.stringify(names(shown.tints)) === JSON.stringify(TINTS) &&
    [shown.change, shown.sort, shown.align, shown.switches, shown.copy, shown.remove].every((group) => group.length === 0),
  JSON.stringify([shown, await selected()]),
);
same("a cell with no colour of its own says None, whatever its row's and its column's", tinted(shown.tints), ["tint-none"]);
await run("cell", "tint-green");
shown = await panel();
same("a colour chosen is the cell's", [(await colours()).cells[2], tinted(shown.tints)], ["- - green - -", ["tint-green"]]);
await page.evaluate(() => window.doklin.tablePanel("table"));
shown = await panel();
same("the table's part has the switch for its stripes, and no colours", [shown.switches, shown.tints], [[{ name: "stripes", label: "Striped rows", on: false }], []]);
await run("table", "stripes");
shown = await panel();
same("the switch turns the stripes on, and says so", [(await colours()).striped, shown.switches[0].on], [true, true]);
text = (await written()).markdown;
step(
  "what a write holds says the colours where the Mac's would",
  text.includes("| Task <!-- table: striped -->") &&
    text.includes("| Status <!-- column: yellow -->") &&
    text.includes("| Onboarding emails <!-- row: red -->") &&
    text.includes("| Drafting <!-- cell: green -->"),
  text,
);
await command("undo");
await command("undo");
shown = await panel();
same("Undo takes a choice back, and the panel shows the table as it is", [(await colours()).striped, (await colours()).cells[2], shown.switches[0].on], [false, "- - - - -", false]);
await page.evaluate(() => window.doklin.tablePanel("row"));
await run("row", "tint-none");
shown = await panel();
same("None takes a row's colour off", [(await colours()).rows, tinted(shown.tints)], ["- - - -", ["tint-none"]]);
await page.evaluate(() => window.doklin.editable(false));
await sleep(200);
const held = (await written()).markdown;
await run("column", "tint-pink");
await run("table", "stripes");
same("a note that is not this phone's to change takes no colour", (await written()).markdown, held);
await page.evaluate(() => window.doklin.editable(true));

/* ---------- A grip dragged ---------- */

await open(PLAN);
await cell(2, 2).tap();
await sleep(150);
let before = await column(0);
let rowHeight = (await box(`${ROWS}:nth-child(2)`)).height;
await dragGrip("row", { x: 2, y: 6 });
await sleep(200);
shown = await panel();
step("a grip that slips a little under a finger is a press, not a drag", JSON.stringify(await column(0)) === JSON.stringify(before) && shown?.shown === "row", JSON.stringify([await column(0), shown?.shown]));
await page.evaluate(() => window.doklin.tablePanelClosed());
await cell(2, 2).tap();
await sleep(150);
sent = await count("tablePanel");
await dragGrip("row", { x: 0, y: rowHeight * 1.6 }, false);
step("a grip dragged shows where its row would land", (await box(".table-drop")) !== null);
await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 7, pointerType: "touch", bubbles: true })));
await sleep(200);
same("and dropped, the row is there", await column(0), ["Task", "Onboarding emails", "Pricing page copy", "Billing migration"]);
step("a drag asks for no panel, and the keyboard stays", (await count("tablePanel")) === sent && (await hasKeys()), `${sent} then ${await count("tablePanel")}`);

await cell(2, 3).tap();
await sleep(150);
// From the middle of the third column to just inside the second's left edge.
const owner = await box(`${ROWS}:nth-child(1) > :nth-child(2)`);
const status = await box(`${ROWS}:nth-child(1) > :nth-child(3)`);
await dragGrip("column", { x: owner.left + 6 - (status.left + status.width / 2), y: 0 });
await sleep(200);
same("a column's grip dragged left moves the column", (await grid())[0], ["Task", "Status", "Owner", "Due", "Notes"]);
await cell(3, 1).tap();
await sleep(150);
await tapGrip("row");
await dragGrip("row", { x: 0, y: rowHeight * 1.2 });
await sleep(200);
shown = await panel();
step(
  "a grip dragged with the panel up moves its row and brings no keyboard: the panel stays, about the row where it is now",
  shown?.shown === "row" && shown.title === "Row 3" && !(await hasKeys()) && JSON.stringify(await column(0)) === JSON.stringify(["Task", "Onboarding emails", "Billing migration", "Pricing page copy"]),
  JSON.stringify([shown?.shown, shown?.title, await hasKeys(), await column(0)]),
);
await page.evaluate(() => window.doklin.focus());
await sleep(150);

await page.locator(".table-add.is-row:not([hidden])").tap();
await sleep(200);
await type("last");
rows = await grid();
same("the bar under the table adds a row at its end, with the caret in it", [rows.length, rows[4][0]], [5, "last"]);

// The header row is set heavier than the rows under it: a column is as
// wide as its header as the header is drawn.
await open("| Customer satisfaction | N | Monthly **recurring** revenue |\n| --- | --- | --- |\n| 4 | 1 | 2 |\n");
look = await page.evaluate(() => {
  const rows = [...document.querySelectorAll(".milkdown .dk-table tr")];
  const head = rows[0].children[0];
  const words = document.createRange();
  words.selectNodeContents(head.querySelector("p"));
  return {
    weight: getComputedStyle(head.querySelector("p")).fontWeight,
    heights: rows.map((row) => row.getBoundingClientRect().height),
    // What the words take, and what the cell leaves them.
    words: words.getBoundingClientRect().width,
    room: head.querySelector("p").getBoundingClientRect().width,
  };
});
step(
  "a column is as wide as its header set heavier: the header row is one line",
  look.weight === "600" && look.heights.every((height) => height === 38) && look.words <= look.room + 0.5,
  JSON.stringify(look),
);

/* ---------- A new table ---------- */

await open("First.\n\nSecond.\n");
await page.locator(".milkdown .ProseMirror p").first().tap();
await sleep(150);
await command("table");
await type("A");
rows = await grid();
same("Table, from the panel that turns a block into another: a table of three by three under the block, the caret in its first cell", rows, [
  ["A", "", ""],
  ["", "", ""],
  ["", "", ""],
]);
text = (await written()).markdown;
step("it is written under the block the caret was in", /^First\.\n\n\| A\s+\|/.test(text) && text.endsWith("\n\nSecond.\n"), text);
said = await selection();
same("and the bar is the table's", said.table, { row: 0, column: 0, rows: 3, columns: 3 });

/* ---------- The widths a note was saved with ---------- */

const id = await page.evaluate(async () => {
  const { tableSignature } = await import("/src/tableWidths.ts");
  const { deriveId } = await import("/src/metaFile.ts");
  return deriveId(tableSignature(5, ["Task", "Owner", "Status", "Due", "Notes"]), 0);
});
await open(PLAN, JSON.stringify({ t: "tcols", id, cols: [240, 0, 150, 0, 0] }) + "\n");
const widths = () =>
  page.evaluate((rows) => [...document.querySelector(rows).children].map((el) => Math.round(el.getBoundingClientRect().width)), ROWS);
let wide = await widths();
step("columns are as wide as the note was saved with, and the others as wide as what they hold", wide[0] === 240 && wide[2] === 150 && wide[1] < 150, JSON.stringify(wide));
same("what a write holds says the widths", (await written()).tables, [{ id, cols: [240, 0, 150, 0, 0] }]);
bridge("tables", (await written()).tables);
same("so does the baseline the app measures a save from", (await last("loaded")).tables, [{ id, cols: [240, 0, 150, 0, 0] }]);
await cell(1, 2).tap();
await sleep(150);
await page.keyboard.press("End");
await type("s");
await sleep(700);
let now = (await written()).tables;
step("a header renamed here takes its table's widths along", now.length === 1 && now[0].id !== id && JSON.stringify(now[0].cols) === "[240,0,150,0,0]" && JSON.stringify((await last("changed")).tables) === JSON.stringify(now), JSON.stringify(now));
await cell(2, 1).tap();
await sleep(150);
await tapGrip("column");
shown = await panel();
step("Fit to content is offered for a column with a width of its own", shown?.change.find((it) => it.name === "fit")?.enabled === true, JSON.stringify(shown?.change));
const changes = await count("changed");
await run("column", "fit");
await sleep(700);
wide = await widths();
now = (await written()).tables;
step(
  "fitted, the column is as wide as what it holds, and the app is told the widths changed",
  wide[0] < 240 && JSON.stringify(now[0]?.cols) === "[0,0,150,0,0]" && (await count("changed")) > changes && JSON.stringify((await last("changed")).tables) === JSON.stringify(now),
  JSON.stringify([wide, now]),
);

/* ---------- A note another device holds ---------- */

await open(PLAN);
await cell(3, 3).tap();
await sleep(150);
await tapGrip("column");
shown = await panel();
before = (await written()).markdown;
await page.evaluate(() => window.doklin.editable(false));
await sleep(200);
shown = await panel();
step("a note that is no longer this phone's to change puts its panel away", shown === null, JSON.stringify(shown));
await command("tableAddRow");
await command("tableAddColumn");
await command("bullet");
await run("column", "delete");
same("no key of the bar and no entry of a panel changes it", (await written()).markdown, before);
sent = await count("tablePanel");
await cell(3, 3).tap();
await sleep(150);
await command("tableMore");
step(
  "it shows no grip, and More asks for no panel",
  (await page.locator(".table-grip:not([hidden])").count()) === 0 && (await count("tablePanel")) === sent,
  `${await page.locator(".table-grip:not([hidden])").count()} grips; ${sent} then ${await count("tablePanel")}`,
);
await page.evaluate(() => window.doklin.editable(true));
await cell(3, 3).tap();
await sleep(150);
await command("tableAddRow");
step("its own again, the bar's keys work", (await grid()).length === 5, JSON.stringify(await grid()));

/* ---------- A long table: the page is its pane ---------- */

const LONG = `Top.\n\n| N | Name | Note |\n| --- | --- | --- |\n${Array.from({ length: 600 }, (_, i) => `| ${i + 1} | Row ${i + 1} | ${i % 7 === 0 ? "A longer note that wraps on a phone, to make the row taller than a line" : "ok"} |`).join("\n")}\n\nEnd.\n`;
await open(LONG);
const drawn = () =>
  page.evaluate((rows) => {
    const all = [...document.querySelectorAll(rows)];
    const kept = all.flatMap((tr, i) => (tr.classList.contains("dk-row-kept") ? [i] : []));
    return { rows: all.length, kept: kept.length, first: kept[0] ?? -1, last: kept.at(-1) ?? -1 };
  }, ROWS);
let kept = await drawn();
step("of a long table only the rows near what the page shows are drawn", kept.rows === 601 && kept.kept > 10 && kept.kept < 150 && kept.first === 0, JSON.stringify(kept));
await page.evaluate(() => window.scrollTo(0, 9000));
await sleep(500);
let far = await drawn();
look = await page.evaluate((rows) => {
  const all = [...document.querySelectorAll(rows)];
  const inView = all.findIndex((tr) => tr.getBoundingClientRect().bottom > 0);
  const over = document.querySelector(".dk-table-over");
  const head = over?.querySelector(".dk-table-head")?.getBoundingClientRect();
  return { inView, stuck: over?.classList.contains("is-stuck") ?? false, head: head ? [Math.round(head.top), Math.round(head.height)] : null, copy: over?.querySelector(".dk-table-head-row")?.textContent ?? "" };
}, ROWS);
step("scrolled down the page, the rows there are the ones drawn", far.first > 50 && far.first <= look.inView && far.last >= look.inView + 15 && far.kept < 150, JSON.stringify([far, look]));
step("and a copy of the header row stays at the top of the page", look.stuck && look.head?.[0] === 0 && look.head[1] > 30 && look.copy === "NNameNote", JSON.stringify(look));

/* ---------- An iPad with a keyboard: a table as a sheet ---------- */

const PAD = { width: 1024, height: 700 };
const HEAD = ["Task", "Owner", "Status", "Days", "Notes", "Ticket", "Area", "Reviewer", "Updated", "Sprint", "Risk", "Due"];
const LONG_NOTE = "Blocked on the invoice export. Sam is asking the bank for a test file, and the answer decides whether this ships.";
const TASKS = `Intro paragraph.\n\n## Launch tasks\n\n${[
  `| ${HEAD.join(" | ")} |`,
  `| ${HEAD.map(() => "---").join(" | ")} |`,
  ...Array.from({ length: 60 }, (_, r) => `| ${HEAD.map((h, c) => (c === 0 ? `Task number ${r + 1}` : c === 3 ? String((r % 6) + 1) : c === 4 && r % 5 === 2 ? LONG_NOTE : `${h.slice(0, 3)}-${r + 1}`)).join(" | ")} |`),
].join("\n")}\n\nAfter the table.\n`;
await open(TASKS, null, PAD);
// The key a keyboard opens a sheet with: Command where ProseMirror takes
// the platform for Apple's, as on an iPad.
const MOD = (await page.evaluate(() => /Mac|iP(hone|[oa]d)/.test(navigator.platform))) ? "Meta" : "Control";
const sheetKey = async () => {
  await page.keyboard.press(`${MOD}+Alt+Enter`);
  await sleep(400);
};
const sheets = async (set) => {
  await page.evaluate((set) => window.doklin.sheets(set), set);
  await sleep(250);
};
/** The sheet the app was last told of; null for the note. */
const sheetSaid = async () => {
  await sleep(150);
  return (await last("sheet"))?.sheet ?? null;
};
const onSheet = () =>
  page.evaluate(() => {
    const shows = (el) => !!el && el.getClientRects().length > 0;
    return {
      page: document.documentElement.classList.contains("is-sheet"),
      editor: !!document.querySelector(".milkdown .ProseMirror.dk-sheet-on"),
      title: shows(document.querySelector(".dk-note-title")),
      // Of the note's blocks, the ones that show.
      blocks: [...document.querySelectorAll(".milkdown .ProseMirror > *")].filter((el) => shows(el) && !el.classList.contains("ProseMirror-virtualcursor")).length,
      numbers: document.querySelectorAll(".sheet-number").length,
      pieces: document.querySelectorAll(".sheet-piece").length,
    };
  });
const chosen = () =>
  page.evaluate((rows) => [...document.querySelectorAll(`${rows} > .selectedCell`)].map((el) => el.textContent), ROWS);
const opener = () => page.locator(".table-open:not([hidden])");

await cell(3, 3).tap();
await sleep(200);
await command("tableMore");
await page.evaluate(() => window.doklin.tablePanel("table"));
shown = await panel();
step("a device that has not said it opens sheets: the table's panel offers none", shown?.shown === "table" && shown.change.length === 0, JSON.stringify(shown?.change));
await page.evaluate(() => window.doklin.focus());
await sleep(200);
await sheetKey();
look = await onSheet();
step("nor does the key open one, and the table has no button for it", !look.page && !look.editor && (await opener().count()) === 0 && (await sheetSaid()) === null, JSON.stringify(look));

await sheets({ on: true, wrap: false });
step("a device that opens sheets: the table the caret is in has the button", (await opener().count()) === 1);
await command("tableMore");
await page.evaluate(() => window.doklin.tablePanel("table"));
shown = await panel();
same("and its panel offers the sheet, as the Mac's menu words it", shown?.change, [{ name: "sheet", label: "Open as a sheet", enabled: true, danger: false }]);
same("with what a sheet of the table keeps in view beside its stripes: nothing, until asked", shown?.switches, [
  { name: "stripes", label: "Striped rows", on: false },
  { name: "freeze-header", label: "Freeze header row", on: false },
  { name: "freeze-column", label: "Freeze first column", on: false },
]);
await run("table", "sheet");
await sleep(400);
let sheet = await sheetSaid();
same("the panel's entry opens the table as a sheet, and the app is told what its bar says", sheet, { label: "Launch tasks", size: "60 rows · 12 columns", summary: null });
look = await onSheet();
step(
  "the page shows the sheet and nothing else of the note: no title, the table alone, its strip and its row numbers",
  look.page && look.editor && !look.title && look.blocks === 1 && look.pieces === 12 && look.numbers > 10,
  JSON.stringify(look),
);
step("the panel went with the note it was over", (await panel()) === null);
same("the cell the caret was in is the cell selected, and the sheet has the keys", [await chosen(), await hasKeys()], [["Sta-2"], true]);

await page.keyboard.press("ArrowRight");
await page.keyboard.press("Shift+ArrowDown");
sheet = await sheetSaid();
same("the arrows walk the cells, and several selected are summed for the bar", [await chosen(), sheet?.summary], [["2", "3"], "Count 2 · Sum 5 · Average 2.5"]);
bridge("sheet", sheet);
await page.keyboard.press("ArrowUp");
await type("9");
await page.keyboard.press("Enter");
await sleep(200);
step(
  "a letter starts the selected cell anew, and Return goes on to the cell under it",
  (await column(3))[1] === "9" && JSON.stringify(await chosen()) === '["2"]' && /\| Task number 1 +\| Own-1 +\| Sta-1 +\| 9 +\|/.test((await written()).markdown),
  JSON.stringify([(await column(3)).slice(0, 4), await chosen()]),
);
same("one cell selected is not summed", (await sheetSaid())?.summary, null);

// What is where with the page scrolled 300 across and 600 down.
const scrolledSheet = async () => {
  await page.evaluate(() => window.scrollTo(300, 600));
  await sleep(500);
  const at = await page.evaluate((rows) => {
    const all = [...document.querySelectorAll(rows)];
    const inView = all.find((tr, i) => i > 0 && tr.getBoundingClientRect().top > 60);
    const strip = document.querySelector(".sheet-strip").getBoundingClientRect();
    const head = all[0].getBoundingClientRect();
    const first = inView.children[0].getBoundingClientRect();
    const number = [...document.querySelectorAll(".sheet-number")].find((el) => Math.abs(el.getBoundingClientRect().top - inView.getBoundingClientRect().top) < 2);
    return {
      scroll: [Math.round(scrollX), Math.round(scrollY)],
      strip: Math.round(strip.top),
      head: Math.round(head.top - strip.bottom),
      headText: all[0].children[0].textContent,
      first: Math.round(first.left),
      number: number ? [Math.round(number.getBoundingClientRect().left), number.textContent, inView.children[0].textContent] : null,
      classes: document.querySelector(".milkdown").className,
    };
  }, ROWS);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  return at;
};
look = await scrolledSheet();
step(
  "the page scrolls the sheet both ways under its strip and its row numbers, its header row and first column with the rest",
  look.scroll[0] > 100 && look.scroll[1] === 600 && look.strip === 0 && look.head === -600 && look.first === 40 - look.scroll[0] && look.number?.[0] === 0 && look.number[2] === `Task number ${look.number[1]}` && /is-scrolled-down/.test(look.classes) && /is-scrolled-right/.test(look.classes),
  JSON.stringify(look),
);
// The table's part of the panel has what the Mac's bar has under Freeze.
await command("tableMore");
await page.evaluate(() => window.doklin.tablePanel("table"));
await run("table", "freeze-header");
await run("table", "freeze-column");
shown = await panel();
same(
  "Freeze in the table's part of the panel: the table says so in its header row, and the switches are on",
  [(await written()).markdown.split("\n").find((line) => line.startsWith("| Task")).split(" | ")[0], shown?.switches.slice(1).map((it) => it.on)],
  ["| Task <!-- freeze: header --> <!-- freeze: column -->", [true, true]],
);
await page.evaluate(() => window.doklin.focus());
await sleep(200);
look = await scrolledSheet();
step(
  "and the sheet then keeps its header row and its first column in view",
  look.scroll[1] === 600 && look.strip === 0 && look.head === 0 && look.headText === "Task" && look.first === 40,
  JSON.stringify(look),
);

const rowHeights = () => page.evaluate((rows) => [...document.querySelectorAll(rows)].slice(1, 5).map((tr) => Math.round(tr.getBoundingClientRect().height)), ROWS);
same("a long cell is cut to one line", await rowHeights(), [25, 25, 25, 25]);
await sheets({ on: true, wrap: true });
let tall = await rowHeights();
step("the app's Wrap shows all a cell holds, on as many lines as it takes", tall[0] === 25 && tall[2] > 40, JSON.stringify(tall));
await sheets({ on: true, wrap: false });
same("and off again, one line a row", await rowHeights(), [25, 25, 25, 25]);

const widthsSet = () => page.evaluate((rows) => [...document.querySelector(`${rows}:nth-child(1)`).children].filter((el) => el.hasAttribute("data-colwidth")).length, ROWS);
same("no column has a width of its own yet", await widthsSet(), 0);
await page.evaluate(() => window.doklin.sheetFit());
await sleep(300);
step("the app's Fit columns makes every column as wide as what it holds, and a write holds the widths", (await widthsSet()) === 12 && (await written()).tables[0]?.cols.every((w) => w > 0), JSON.stringify((await written()).tables));

await page.locator(".sheet-strip .sheet-column:nth-of-type(3) .sheet-piece").tap();
await sleep(250);
shown = await panel();
step("a press of a column's piece of the strip selects the column and asks for its panel", shown?.shown === "column" && shown.title === "Status column" && (await chosen()).length === 61, JSON.stringify([shown?.title, (await chosen()).length]));
await page.evaluate(() => window.doklin.focus());
await sleep(200);
step("the keys asked back: the panel goes and the column stays selected, as cells are in a sheet", (await panel()) === null && (await chosen()).length === 61 && (await hasKeys()), JSON.stringify([(await chosen()).length, await hasKeys()]));

await cell(5, 2).tap();
await sleep(200);
await page.evaluate(() => window.doklin.editable(false));
await sleep(200);
const widthsThen = (await written()).tables;
await page.evaluate(() => window.doklin.sheetFit());
await page.keyboard.press("ArrowDown");
await sleep(200);
step("a note that cannot be changed: the sheet still walks its cells, and Fit columns changes nothing", JSON.stringify(await chosen()) === '["Own-5"]' && JSON.stringify((await written()).tables) === JSON.stringify(widthsThen), JSON.stringify(await chosen()));
await page.evaluate(() => window.doklin.editable(true));
await sleep(200);

await page.evaluate(() => window.doklin.sheetLeave());
await sleep(500);
look = await onSheet();
let caret = await page.evaluate(() => {
  const selection = getSelection();
  const cell = selection.anchorNode && (selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentElement).closest("td, th");
  const at = cell?.getBoundingClientRect();
  return { cell: cell?.textContent ?? null, collapsed: selection.isCollapsed, inView: !!at && at.top >= 0 && at.bottom <= innerHeight };
});
step(
  "the app's way back: the note again, at the cell that was selected in the sheet, and the app is told no sheet shows",
  !look.page && !look.editor && look.title && look.blocks > 3 && (await sheetSaid()) === null && caret.cell === "Own-5" && caret.inView,
  JSON.stringify([look, caret]),
);

await sheetKey();
look = await onSheet();
step("the key opens the table the caret is in", look.page && look.editor && (await sheetSaid())?.label === "Launch tasks" && JSON.stringify(await chosen()) === '["Own-5"]', JSON.stringify([look, await chosen()]));
await sheetKey();
look = await onSheet();
step("and in the sheet the key goes back to the note", !look.page && !look.editor && (await sheetSaid()) === null, JSON.stringify(look));

await opener().tap();
await sleep(400);
look = await onSheet();
step("the table's button opens it too", look.page && look.editor && (await sheetSaid())?.size === "60 rows · 12 columns", JSON.stringify(look));

await sheets({ on: false, wrap: false });
look = await onSheet();
step("a keyboard taken away leaves the sheet that shows: only the person puts one away", look.page && look.editor && (await sheetSaid()) !== null, JSON.stringify(look));
await sheets({ on: true, wrap: false });

await command("tableMore");
await page.evaluate(() => window.doklin.tablePanel("table"));
await sleep(150);
await run("table", "delete-table");
await sleep(400);
look = await onSheet();
step(
  "the table deleted in its sheet: the note is what there is to show",
  !look.page && !look.editor && look.title && (await sheetSaid()) === null && (await page.locator(".milkdown .dk-table").count()) === 0,
  JSON.stringify(look),
);
await command("undo");
await sleep(300);
look = await onSheet();
step("Undo there brings the table back, in the note", !look.page && (await page.locator(".milkdown .dk-table").count()) === 1 && (await sheetSaid()) === null, JSON.stringify(look));

await cell(3, 2).tap();
await sleep(200);
await sheetKey();
step("a sheet is up", (await onSheet()).page);
await page.evaluate(
  (markdown) =>
    window.doklin.load({ markdown, base: null, meta: null, note: "Library/other.md", name: "Other", documents: [], recent: [], workspace: "Acme", people: null, readers: null, shares: {}, block: null, prefix: null, naming: false, tags: [], drive: null }),
  PLAN,
);
await sleep(600);
look = await onSheet();
step("another note handed to the page: it shows the note, and the app is told no sheet shows", !look.page && !look.editor && look.title && (await sheetSaid()) === null, JSON.stringify(look));
await cell(3, 2).tap();
await sleep(200);
await sheetKey();
same("the device still opens sheets there: what its bar says of a table under no heading", await sheetSaid(), { label: "Table", size: "3 rows · 5 columns", summary: null });
await sheetKey();
await sheets({ on: false, wrap: false });
await sheetKey();
look = await onSheet();
step("a device that no longer opens sheets: the key opens none, and the button is gone", !look.page && !look.editor && (await opener().count()) === 0, JSON.stringify(look));

await context.close();
await browser.close();
if (WRITE_FIXTURE) writeFileSync(FIXTURE, JSON.stringify(fixture, null, 2) + "\n");
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
