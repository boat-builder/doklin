// Drives a table opened as a sheet in the REAL App (split.html boots <App/>
// over an in-memory IPC stub with a /docs workspace): the sheet's tab beside
// its note's, its bar and the bar's tools (colour, stripes, alignment,
// Freeze, Wrap, Fit, Comment), comments on a sheet's cells, what is typed
// in it reaching the note's file, the place each view is left at, the keys
// that close and cycle tabs, a second sheet, a table that is gone, and a
// sheet beside its note in a split. The
// sheet's own manners in the editor are drive-sheet.mjs. Needs the
// repo-root vite dev server (port 1420, or PORT).
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? " — " + detail : ""}`);
};
const same = (name, got, want) => step(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

async function poll(fn, timeout = 6000, every = 100) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, every));
  }
  throw new Error("poll timeout: " + last);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => {
  console.log("PAGEERROR:", e.message);
  step("no page error", false, e.message);
});
const MOD = process.platform === "darwin" ? "Meta" : "Control";
// A Mac's Home and End scroll the page; Cmd and an arrow go along the line.
const LINE_END = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

// The note: a heading, a 40-row table under "Tasks", and a small one under
// "People", with enough around them that the note scrolls.
const WEEKS = ["W1", "W2", "W3", "W4", "W5", "W6", "W7"];
const tasks = Array.from(
  { length: 40 },
  (_, r) =>
    `| Task number ${r + 1} | ${["Maya", "Jonas", "Priya", "Sam"][r % 4]} | ${["In review", "Drafting", "At risk", "Done"][r % 4]} | ${(r % 6) + 1} | ${r % 9 === 2 ? "Blocked on the invoice export. Sam is asking the bank for a test file." : ""} |${WEEKS.map((_, w) => ` ${(r + w) % 3 ? "" : "x"} |`).join("")}`,
).join("\n");
const filler = (n) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} of the plan, long enough to take a line of its own on the page.`).join("\n\n");
const NOTE = `# Launch plan\n\n${filler(12)}\n\n## Tasks\n\n| Task | Owner | Status | Days | Notes |${WEEKS.map((w) => ` ${w} |`).join("")}\n|${" --- |".repeat(5 + WEEKS.length)}\n${tasks}\n\nBelow the table.\n\n## People\n\n| Name | Role |\n| --- | --- |\n| Ada | Engineer |\n| Grace | Admiral |\n\nThe end.\n`;

await page.goto(`http://localhost:${process.env.PORT ?? 1420}/verify-harness/split.html`);
await poll(async () => (await page.locator(".milkdown .ProseMirror").count()) === 1);
await page.evaluate((note) => window.__fs.set("/docs/third.md", note), NOTE);
await page.locator('[data-tree-path="/docs/third.md"]').click();
await poll(async () => (await page.locator(".milkdown .dk-table").count()) === 2);
await sleep(500);

const SHEET = ".milkdown .dk-sheet table tbody tr";
const tabs = () => page.evaluate(() => [...document.querySelectorAll(".tab-strip .tab")].map((el) => `${el.classList.contains("is-sheet") ? "sheet:" : ""}${el.querySelector(".tab-label").textContent}${el.classList.contains("is-active") ? "*" : ""}`));
const shown = (side = "left") => page.evaluate((side) => !!document.querySelector(`.editor-pane[data-side="${side}"] .ProseMirror.dk-sheet-on`), side);
const bar = (side = "left") => page.evaluate((side) => document.querySelector(`.editor-pane[data-side="${side}"] .sheet-bar`)?.innerText.replace(/\s+/g, " ").trim() ?? null, side);
const wrap = (side = "left") => page.locator(`.editor-pane[data-side="${side}"] .editor-wrap`);
const scroll = (side = "left") => wrap(side).evaluate((el) => [Math.round(el.scrollLeft), Math.round(el.scrollTop)]);
const cell = (r, c, side = "left") => page.locator(`.editor-pane[data-side="${side}"] ${SHEET}:nth-child(${r}) > :nth-child(${c})`);
const selected = (side = "left") =>
  page.evaluate(
    ([rows, side]) =>
      [...document.querySelectorAll(`.editor-pane[data-side="${side}"] ${rows} > .selectedCell`)].map((el) => [
        [...el.parentElement.parentElement.children].indexOf(el.parentElement) + 1,
        [...el.parentElement.children].indexOf(el) + 1,
      ]),
    [".milkdown .dk-table table tbody tr", side],
  );
const file = () => page.evaluate(() => window.__fs.get("/docs/third.md"));
// The bar's tools, by the names it asks the editor for them by, and one of them.
const toolNames = (side = "left") => page.locator(`.editor-pane[data-side="${side}"] .sheet-bar-tools [data-tool]`).evaluateAll((els) => els.map((el) => el.dataset.tool));
const tool = (name) => page.locator(`.sheet-bar-tools [data-tool="${name}"]`);
const listed = (name) => page.locator(`[data-tool-list] [data-tool="${name}"]`);
// The table's header row and the line under it, as the note's file has them.
const headLines = async () => {
  const lines = (await file()).split("\n");
  const at = lines.findIndex((line) => line.startsWith("| Task "));
  return [lines[at], lines[at + 1]];
};
const noteTable = (n) => page.locator(".milkdown .dk-table").nth(n);

/* ---------- Opening: a tab beside the note's ---------- */

await wrap().evaluate((el) => el.scrollTo(0, 300));
await sleep(200);
await noteTable(0).locator("tbody tr:nth-child(3) > :nth-child(2)").hover();
await sleep(250);
const noteAt = await scroll();
await page.locator(".table-open").click();
await poll(() => shown());
await sleep(300);
same("the sheet has a tab of its own right after its note's, and it is the one lit", await tabs(), ["notes", "other", "third", "sheet:Tasks*"]);
same("its bar says where the table is and how big it is", await bar(), "third Tasks 40 rows · 12 columns");
same(
  "and has the table's tools in plain sight: colour, stripes, alignment, Freeze, Wrap, Fit and Comment",
  await toolNames(),
  ["fill", "stripes", "align-left", "align-center", "align-right", "freeze", "wrap", "fit", "comment"],
);
step(
  "the note's title, tags and the switch to its page are not a sheet's",
  (await page.locator(".doc-title").count()) === 0 && (await page.locator(".view-toggle").count()) === 0,
);
await page.screenshot({ path: SHOTS + "sheet-app.png" });

/* ---------- One note: what is typed in the sheet is in its file ---------- */

await cell(3, 2).click();
await page.keyboard.type("Zofia");
await page.keyboard.press("Enter");
await poll(async () => /\| Task number 2 +\| Zofia +\|/.test(await file()), 8000);
step("what is typed in the sheet is saved in the note's file", true);

/* ---------- Each view is left where it was ---------- */

await wrap().evaluate((el) => el.scrollTo(60, 420));
await sleep(200);
const sheetAt = await scroll();
step("the sheet scrolls both ways in its pane", sheetAt[0] === 60 && sheetAt[1] > 300, JSON.stringify(sheetAt));
await page.locator(".tab:not(.is-sheet) .tab-main", { hasText: "third" }).click();
await poll(async () => !(await shown()));
await sleep(300);
same("the note's tab shows the note again, where it was left, and the sheet's tab stays", [await tabs(), await scroll()], [["notes", "other", "third*", "sheet:Tasks"], noteAt]);
step("with its title back", (await page.locator(".doc-title").count()) === 1);
await page.locator(".tab.is-sheet .tab-main", { hasText: "Tasks" }).click();
await poll(() => shown());
await sleep(300);
same("and the sheet's tab the sheet, where it was left", await scroll(), sheetAt);
await page.keyboard.press("ArrowDown");
await sleep(150);
step("the keys are the sheet's as soon as its tab is clicked", (await selected()).length === 1 && (await selected())[0][0] === 5, JSON.stringify(await selected()));
// The key brought its cell into view, so the sheet is somewhere else now.
const keyAt = await scroll();
step("and the key brings its cell into view", keyAt[1] < sheetAt[1], JSON.stringify(keyAt));

// Another note and back: the sheet is what its note comes back showing.
await page.locator(".tab-main", { hasText: "other" }).click();
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Other"));
same("another note in front: the sheet's tab is still its note's neighbour", await tabs(), ["notes", "other*", "third", "sheet:Tasks"]);
await page.locator(".tab.is-sheet .tab-main", { hasText: "Tasks" }).click();
await poll(() => shown());
await sleep(400);
same("from another note the sheet's tab brings the sheet back, where it was left", [await tabs(), await scroll()], [["notes", "other", "third", "sheet:Tasks*"], keyAt]);

/* ---------- The bar ---------- */

await wrap().evaluate((el) => el.scrollTo(0, 0));
await sleep(150);
await cell(3, 4).click();
await page.keyboard.down("Shift");
await cell(8, 4).click();
await page.keyboard.up("Shift");
await sleep(200);
same("several cells selected: the bar counts them and sums the numbers", await page.locator(".sheet-summary, [data-testid=sheet-summary]").first().textContent(), "Count 6 · Sum 21 · Average 3.5");
await tool("wrap").click();
await sleep(300);
step(
  "Wrap lets a row grow, and is kept on this device",
  (await page.evaluate((rows) => document.querySelectorAll(rows)[3].getBoundingClientRect().height, SHEET)) > 30 &&
    (await page.evaluate(() => localStorage.getItem("doklin:sheet-wrap"))) === "1",
);
await tool("wrap").click();
await sleep(200);
await tool("fit").click();
await sleep(300);
step(
  "Fit columns gives every column a width",
  await page.evaluate((rows) => [...document.querySelector(`${rows}:nth-child(1)`).children].every((el) => el.hasAttribute("data-colwidth")), ".milkdown .dk-table table tbody tr"),
);

/* ---------- The bar's tools: what a right-click gives, in plain sight ---------- */

await cell(5, 2).click();
await tool("fill").click();
same(
  "Fill lists the colours of what is selected, under what that is",
  [await page.locator("[data-tool-list] .table-tints-title").textContent(), await page.locator("[data-tool-list] .table-tint").count()],
  ["Cell colour", 9],
);
await page.locator('[data-tool-list] .table-tint[aria-label="Green"]').click();
await poll(async () => /\| Task number 4 +\| Sam <!-- cell: green --> +\|/.test(await file()), 8000);
same(
  "a colour picked there is the cell's in the note's file; the list is put away, the cell still selected, and the tool shows its colour",
  [await page.locator("[data-tool-list]").count(), await selected(), await page.locator(".sheet-tool-ink").getAttribute("data-colour")],
  [0, [[5, 2]], "green"],
);
await page.locator(".sheet-number", { hasText: /^7$/ }).click();
await tool("fill").click();
same("a whole row selected: the colours are the row's", await page.locator("[data-tool-list] .table-tints-title").textContent(), "Row colour");
await page.locator('[data-tool-list] .table-tint[aria-label="Yellow"]').click();
await poll(async () => /\| Task number 7 <!-- row: yellow --> +\|/.test(await file()), 8000);
step("and a colour picked is the row's", true);
await tool("stripes").click();
await poll(async () => (await headLines())[0].startsWith("| Task <!-- table: striped -->"), 8000);
same("Striped rows in the bar: the table says so, and the tool is lit", await tool("stripes").getAttribute("aria-pressed"), "true");
await cell(5, 2).click();
await tool("align-center").click();
await poll(async () => /^\| -+ \| :-+: \|/.test((await headLines())[1]), 8000);
same(
  "an alignment in the bar is the selected cell's column's, and that one is lit",
  [await tool("align-left").getAttribute("aria-pressed"), await tool("align-center").getAttribute("aria-pressed")],
  ["false", "true"],
);

// Freeze: off until asked for, then said by the table itself.
await tool("freeze").click();
same(
  "Freeze lists what a sheet can keep in view, and a table keeps neither until asked",
  await page.locator('[data-tool-list="freeze"] [role=menuitemcheckbox]').evaluateAll((els) => els.map((el) => `${el.textContent}: ${el.getAttribute("aria-checked")}`)),
  ["Header row: false", "First column: false"],
);
// Where the header row is under the strip, the sheet scrolled down.
const headUnderStrip = async () => {
  await wrap().evaluate((el) => el.scrollTo(0, 420));
  await sleep(250);
  const at = await page.evaluate((rows) => Math.round(document.querySelector(`${rows}:nth-child(1)`).getBoundingClientRect().top - document.querySelector(".sheet-strip").getBoundingClientRect().bottom), SHEET);
  await wrap().evaluate((el) => el.scrollTo(0, 0));
  await sleep(150);
  return at;
};
await page.keyboard.press("Escape");
await poll(async () => (await page.locator("[data-tool-list]").count()) === 0);
same("scrolled down with nothing frozen, the header row goes with its rows", await headUnderStrip(), -420);
await tool("freeze").click();
await listed("freeze-header").click();
await poll(async () => (await headLines())[0].startsWith("| Task <!-- table: striped --> <!-- freeze: header -->"), 8000);
same("Header row picked: the table says so in its own Markdown, and its sheet keeps the row in view", await headUnderStrip(), 0);
await tool("freeze").click();
same("and the list shows it on", await listed("freeze-header").getAttribute("aria-checked"), "true");
await page.keyboard.press("Escape");
await page.locator(".tab:not(.is-sheet) .tab-main", { hasText: "third" }).click();
await poll(async () => !(await shown()));
await sleep(300);
same(
  "in the note the header cell shows none of it",
  await noteTable(0).locator("tbody tr:nth-child(1) > :nth-child(1)").evaluate((el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll(".ProseMirror-trailingBreak").forEach((n) => n.remove());
    return copy.textContent;
  }),
  "Task",
);
await page.locator(".tab.is-sheet .tab-main", { hasText: "Tasks" }).click();
await poll(() => shown());
await sleep(300);

/* ---------- Comments on a sheet's cells ---------- */

const cards = () => page.locator(".comments-rail.is-beside .comment-card");
await cell(4, 3).click();
await tool("comment").click();
await poll(async () => (await page.locator(".comments-rail.is-beside .comment-input").count()) === 1);
same(
  "Comment in the bar: the sheet stays, and a card opens beside the cell with the caret in it",
  [await shown(), await page.evaluate(() => document.activeElement?.classList.contains("comment-input"))],
  [true, true],
);
await page.keyboard.type("Is this still blocked?");
await page.keyboard.press(`${MOD}+Enter`);
await poll(async () => /\| Task number 3 +\| +Priya +\| \{==At risk==\}\{>>/.test(await file()), 8000);
step("the comment is on the cell's words, in the note's file", true);
same("the bar counts the table's comments", await tool("next-comment").textContent(), "1");
step("and the cell says in its corner that it holds one", (await cell(4, 3).getAttribute("class")).includes("dk-sheet-commented"));
const besideCell = await page.evaluate((rows) => {
  const card = document.querySelector(".comments-rail.is-beside .comment-card").getBoundingClientRect();
  const at = document.querySelector(`${rows}:nth-child(4) > :nth-child(3)`).getBoundingClientRect();
  return { right: card.left >= at.right && card.left - at.right < 12, level: Math.abs(card.top - at.top) < 4, text: document.querySelector(".comments-rail.is-beside .comment-card").innerText.includes("Is this still blocked?") };
}, SHEET);
same("the card stands right beside its cell, level with it, and shows the comment", besideCell, { right: true, level: true, text: true });
await page.screenshot({ path: SHOTS + "sheet-app-comment.png" });
await cell(8, 2).click();
await sleep(200);
same("another cell selected: the card is put away", await page.locator(".comments-rail").count(), 0);
await tool("next-comment").click();
await poll(async () => (await cards().count()) === 1);
same("the count goes to the next cell that holds a comment, its card beside it", await selected(), [[4, 3]]);
await page.locator(".comments-rail.is-beside .comment-input").click();
await page.keyboard.type("Yes, until Thursday.");
await page.keyboard.press(`${MOD}+Enter`);
await poll(async () => (await cards().first().locator(".comment-entry").count()) === 2);
step("a reply typed in the card is the thread's", true);
// A cell with no words can hold no comment: a comment's marker holds the words it is on.
await cell(3, 5).click();
await sleep(150);
step("a cell with no words: Comment is off", await tool("comment").isDisabled());
await page.keyboard.press(`${MOD}+Alt+m`);
await poll(async () => (await page.locator("text=A comment goes on words, and this cell has none.").count()) > 0);
step("and its key says why in a sentence", true);
// The key, with words selected in the cell being typed in.
await cell(6, 1).dblclick();
await sleep(200);
await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
await page.keyboard.down("Shift");
for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
await page.keyboard.up("Shift");
await page.keyboard.press(`${MOD}+Alt+m`);
await poll(async () => (await page.locator(".comments-rail.is-beside .comment-input").count()) === 1);
await page.keyboard.type("Only these four letters");
await page.keyboard.press(`${MOD}+Enter`);
await poll(async () => /\| \{==Task==\}\{>>[^|]*<<\} number 5 +\|/.test(await file()), 8000);
same("the comment key, with words selected in the cell typed in: the comment is on those words, and the bar counts two", await tool("next-comment").textContent(), "2");
await page.keyboard.press("Escape");
// The switch that hides a note's comments is over its sheet too.
await page.locator(".comments-toggle").click();
await sleep(250);
same(
  "comments hidden from the switch above: the corner marks go, and the cards",
  [await cell(4, 3).evaluate((el) => getComputedStyle(el, "::before").content), await page.locator(".comments-rail").count()],
  ["none", 0],
);
await tool("next-comment").click();
await poll(async () => (await cards().count()) === 1);
same("the count in the bar shows them again, at the next one", await cell(4, 3).evaluate((el) => getComputedStyle(el, "::before").content), '""');
await cell(2, 1).click();
await sleep(150);

// The note's name in the bar: back to the table, on the cell selected.
await cell(30, 3).scrollIntoViewIfNeeded();
await cell(30, 3).click();
await page.locator(".sheet-bar-note").click();
await poll(async () => !(await shown()));
await sleep(300);
const back = await page.evaluate(() => {
  const el = document.querySelector(".milkdown .dk-table .selectedCell");
  const port = document.querySelector(".editor-wrap").getBoundingClientRect();
  const at = el?.getBoundingClientRect();
  return { cell: el?.textContent ?? null, inView: !!at && at.top >= port.top && at.bottom <= port.bottom };
});
same("the note's name in the bar goes back to the table, on the cell that was selected", back, { cell: "In review", inView: true });

/* ---------- Keys ---------- */

await page.keyboard.press(`${MOD}+Alt+Enter`);
await poll(() => shown());
same("the key in the note goes to the sheet that is open already: no second tab", await tabs(), ["notes", "other", "third", "sheet:Tasks*"]);
await page.keyboard.press("Control+Tab");
await poll(async () => (await tabs())[0] === "notes*");
await page.keyboard.press("Control+Shift+Tab");
await poll(() => shown());
same("Ctrl+Tab goes through notes and sheets in the strip's order", await tabs(), ["notes", "other", "third", "sheet:Tasks*"]);

/* ---------- Find ---------- */

// "Task" is in the note's heading, in the table's header and in each of its
// 40 rows: 42 in the note, 41 in the sheet.
const found = async () => (await page.locator(".find-count").textContent()).trim();
const says = (count) => poll(async () => (await found()) === count).then(() => true, () => false);
await page.keyboard.press(`${MOD}+f`);
await page.locator(".find-input").waitFor();
await page.keyboard.type("Task");
step("a find in a sheet looks through its table, not the rest of the note", await says("1/41"), await found());
same("and goes to the cell of what it found", await selected(), [[1, 1]]);
await page.keyboard.type(" number 38");
step("more typed narrows it", await says("1/1"), await found());
const far = await page.evaluate(() => {
  const el = document.querySelector(".milkdown .dk-sheet .selectedCell");
  const port = document.querySelector(".editor-wrap").getBoundingClientRect();
  const at = el?.getBoundingClientRect();
  return { cell: el?.textContent ?? null, inView: !!at && at.top >= port.top && at.bottom <= port.bottom, typing: document.activeElement?.className };
});
same("a match far down is the selected cell, in view, and the typing stays in the find's box", far, { cell: "Task number 38", inView: true, typing: "find-input" });
await page.keyboard.press("Escape");
await poll(async () => (await page.locator(".find-bar").count()) === 0);
await page.keyboard.press("ArrowDown");
await sleep(150);
same("closed, the sheet has the keys again, from that cell", await selected(), [[40, 1]]);
await page.keyboard.press(`${MOD}+f`);
await page.locator(".find-input").waitFor();
await page.keyboard.type("Task");
await says("1/41");
await page.locator(".tab:not(.is-sheet) .tab-main", { hasText: "third" }).click();
await poll(async () => !(await shown()));
step("the note's tab in front, the same find looks through the note", await says("1/42"), await found());
await page.locator(".tab.is-sheet .tab-main", { hasText: "Tasks" }).click();
await poll(() => shown());
step("and the sheet's tab in front, through its table again", await says("1/41"), await found());
await page.keyboard.press("Escape");
await poll(async () => (await page.locator(".find-bar").count()) === 0);
await sleep(150);
await page.keyboard.press(`${MOD}+w`);
await poll(async () => (await tabs()).length === 3);
same("the key that closes a tab closes the sheet in front, and its note stays", [await tabs(), await shown()], [["notes", "other", "third*"], false]);

/* ---------- Two sheets of one note ---------- */

await wrap().evaluate((el) => el.scrollTo(0, 1e6));
await sleep(200);
await noteTable(1).locator("tbody tr:nth-child(2) > :nth-child(1)").click();
await page.keyboard.press(`${MOD}+Alt+Enter`);
await poll(() => shown());
await noteTable(0).locator("tbody tr").first().waitFor({ state: "attached" });
same("another table of the note opens as a sheet of its own", [await tabs(), await bar()], [["notes", "other", "third", "sheet:People*"], "third People 2 rows · 2 columns"]);
await page.locator(".sheet-bar-note").click();
await poll(async () => !(await shown()));
await wrap().evaluate((el) => el.scrollTo(0, 300));
await noteTable(0).locator("tbody tr:nth-child(3) > :nth-child(2)").click({ button: "right" });
await page.locator("text=Open as a sheet").click();
await poll(() => shown());
same("and the first again, from the cell's menu: each has its tab, in the order they were opened", await tabs(), ["notes", "other", "third", "sheet:People", "sheet:Tasks*"]);

/* ---------- The table is gone ---------- */

await cell(3, 3).click({ button: "right" });
await page.locator("text=Delete table").click();
await poll(async () => (await page.locator(".sheet-gone").count()) === 1);
same(
  "the table deleted: the tab stays and says the table is no longer in the note",
  [await tabs(), await page.locator(".sheet-gone-title").textContent(), await page.locator(".sheet-bar").count()],
  [["notes", "other", "third", "sheet:People", "sheet:Tasks*"], "This table is no longer in third", 0],
);
await page.screenshot({ path: SHOTS + "sheet-app-gone.png" });
await page.keyboard.press(`${MOD}+z`);
await poll(async () => (await page.locator(".sheet-gone").count()) === 0 && (await page.locator(SHEET).count()) === 41);
step("undo brings the table back, and the sheet shows it again", (await bar())?.startsWith("third Tasks 40 rows"));
await cell(3, 3).click({ button: "right" });
await page.locator("text=Delete table").click();
await poll(async () => (await page.locator(".sheet-gone").count()) === 1);
await page.locator(".sheet-gone-button").click();
await poll(async () => !(await shown()));
step("the button there opens the note", (await page.locator(".doc-title").count()) === 1 && (await tabs())[2] === "third*");
await page.locator(".milkdown .ProseMirror").click();
await page.keyboard.press(`${MOD}+z`);
await poll(async () => (await page.locator(".milkdown .dk-table").count()) === 2);

/* ---------- Beside its note, in a split ---------- */

// The sheet's tab dragged down onto the right half.
const tab = await page.locator(".tab.is-sheet .tab-main", { hasText: "Tasks" }).boundingBox();
const area = await page.locator(".editor-pane").first().boundingBox();
await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
await page.mouse.down();
await page.mouse.move(tab.x + tab.width / 2 + 12, tab.y + tab.height / 2, { steps: 3 });
await page.mouse.move(area.x + area.width * 0.8, area.y + 260, { steps: 10 });
await page.mouse.up();
await poll(async () => (await page.locator(".editor-pane").count()) === 2);
await poll(() => shown("right"));
await sleep(400);
same(
  "the sheet's tab dropped on a half: the sheet there, read-only, beside its note",
  [await shown("left"), await shown("right"), (await bar("right"))?.includes("Read-only"), await page.locator('.editor-pane[data-side="right"] .ProseMirror').getAttribute("contenteditable")],
  [false, true, true, "false"],
);
same("a read-only sheet's bar has Wrap alone of the tools", await toolNames("right"), ["wrap"]);
await page.screenshot({ path: SHOTS + "sheet-app-split.png" });
await page.locator('.editor-pane[data-side="left"] .ProseMirror h1').first().click();
await page.keyboard.press(LINE_END);
await page.keyboard.type(" EDITED");
// (The note has comments beside it by now, and in half a window its
// heading takes more than one line: the end of the line is not the
// heading's.)
await poll(async () => /^# Launch.*EDITED/.test(await file()), 8000);
await poll(() => shown("right"), 8000);
step("the note typed in beside it: the sheet stays a sheet when the second view catches up", await shown("right"));
await page.locator('.editor-pane[data-side="right"] .sheet-bar-note').click();
await poll(async () => !(await shown("right")));
step("its bar's note name puts the note in that half again", (await page.locator('.editor-pane[data-side="right"] .doc-title').count()) === 1);
await page.locator('.editor-pane[data-side="right"] .pane-header-close').click();
await poll(async () => (await page.locator(".editor-pane").count()) === 1);

/* ---------- Closing the note ---------- */

await page.locator(".tab:not(.is-sheet)", { hasText: "third" }).locator(".tab-close").click();
await poll(async () => (await tabs()).length === 2);
same("the note's tab closed: its sheets go with it", await tabs().then((t) => t.map((x) => x.replace("*", ""))), ["notes", "other"]);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
