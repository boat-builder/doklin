// Drives the REAL App over board.html (a pretend workspace held in memory)
// through a folder shown as a board (src/Board.tsx, src/boards.ts).
//
// The walk: *Show as Board…* on a folder's menu picks a tag, asks before
// the folder's note with no value gets the tag's first, and writes the
// folder's boards.json, and its board opens in a tab: a column per value in
// the list's order, always; after them what has no column of the tag's (an
// html document, which has no tags, and an unlisted value's notes); a
// subfolder's notes left out, other tags as chips. A card dragged to
// another column sets its note's tag (that line alone) and ranks the
// column; one dragged within its column changes only boards.json; an html
// document can't change column, and no card is dragged to the notes with no
// value. A card lifted adds no column and moves none. "+ New" makes a note
// with the column's value, ranked at its end, open with the caret in its
// title. The tree never opens a board's folder: its row opens the board,
// and nothing opened from the board opens the folder. A card clicked opens
// after the board and closing it comes back; ⌘ opens it behind. Group by
// asks before notes get the other tag's first value, and regroups; a
// right-click on a card is the sidebar's menu for its file, and its Rename…
// opens the note with the title selected, the new name keeping its card's
// place; another device's write shows; a tag renamed rewrites the board;
// the folder renamed takes its board along; *Show as Folder* takes it away
// and opens the folder in the tree; and a tag made from *Show as Board…*
// asks the same before the board is made.
//
// `PORT` picks the vite server (default 1420).
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const PORT = process.env.PORT ?? "1420";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 6000, every = 50) {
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
const settle = (ms = 350) => new Promise((r) => setTimeout(r, ms));
const tried = async (fn) => {
  try {
    return await fn();
  } catch {
    return false;
  }
};

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const page = await browser.newPage({ viewport: { width: 1440, height: 860 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.log("PAGEERROR:", e.message);
});

const ROOT = "/Team notes";
let DIR = `${ROOT}/Launch`;
const row = (path) => page.locator(`[data-tree-path="${path}"]`);
const tabs = () => page.locator(".tab .tab-label").allInnerTexts();
const activeLabel = () => page.locator(".tab.is-active .tab-label").innerText();
const text = (path) => page.evaluate((p) => window.__board.doc(p)?.text ?? null, path);
const boardFile = async () => {
  const t = await text(`${DIR}/boards.json`);
  return t === null ? null : JSON.parse(t);
};
const ranks = async () => Object.fromEntries(Object.entries((await boardFile())?.cards ?? {}).map(([n, c]) => [n, c.rank]));
const columns = () =>
  page
    .locator('[data-testid="board-col"]')
    .evaluateAll((els) => els.map((el) => [el.getAttribute("aria-label"), [...el.querySelectorAll("[data-card]")].map((c) => c.dataset.card)]));
const columnOf = (label) => page.locator(`[data-testid="board-col"][aria-label="${label}"]`);
const card = (name) => page.locator(`[data-card="${name}"]`);
// Where each column sits: its label and its left edge.
const layout = () =>
  page
    .locator('[data-testid="board-col"]')
    .evaluateAll((els) => els.map((el) => [el.getAttribute("aria-label"), Math.round(el.getBoundingClientRect().left)]));
const menuItems = () => page.locator(".tree-context-menu button").allInnerTexts();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Rows drawn inside a folder in the tree.
const rowsIn = (path) => page.locator(`[data-tree-parent="${path}"]`).count();
// The board's folder as the tree draws it: its mark where a chevron would
// be, and nothing inside.
const shut = async () =>
  (await row(DIR).locator(".tree-chevron").count()) === 0 &&
  (await row(DIR).locator('[data-testid="tree-board"]').count()) === 1 &&
  (await rowsIn(DIR)) === 0 &&
  (await row(DIR).locator("xpath=..").getAttribute("aria-expanded")) === null;
const isActive = async (path) => (await row(path).getAttribute("class")).includes("is-active");

/** Drag `name` with the pointer to above `before` in column `to`, or to
 *  the end of that column. */
async function drag(name, to, before = null) {
  const from = await card(name).boundingBox();
  let x;
  let y;
  if (before) {
    const b = await card(before).boundingBox();
    x = b.x + b.width / 2;
    y = b.y + 6;
  } else {
    const col = await columnOf(to).locator(".board-col-add").boundingBox().catch(() => null);
    const box = col ?? (await columnOf(to).boundingBox());
    x = box.x + box.width / 2;
    y = col ? box.y - 4 : box.y + box.height - 8;
  }
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
  await page.mouse.move(x, y, { steps: 12 });
  await settle(120);
  await page.mouse.move(x, y + 1);
  await page.mouse.up();
}

await page.goto(`http://localhost:${PORT}/verify-harness/board.html`);
await poll(async () => (await activeLabel()) === "Ideas", 15000);

/* 1 — *Show as Board…* on a folder: the tags to pick from, the question
       about its note with no value, then that note's tag, the file and the
       board in a tab of its own. The folder, open in the tree, shuts: its
       row is the board's. */
{
  await row(DIR).click();
  await poll(async () => (await rowsIn(DIR)) > 0);
  await row(DIR).click({ button: "right" });
  const items = await menuItems();
  await page.locator(".tree-context-menu button", { hasText: "Show as Board…" }).click();
  const dialog = page.locator('[data-testid="board-show-dialog"]');
  await poll(async () => (await dialog.count()) === 1);
  const picks = await dialog.locator('[data-testid="board-tag-pick"] .board-tag-pick-name').allInnerTexts();
  await settle(250);
  await page.screenshot({ path: SHOTS + "board-01-pick.png" });
  await dialog.locator('[data-testid="board-tag-pick"]', { hasText: "Status" }).click();
  const question = await dialog.locator('[data-testid="board-fill"]').innerText();
  await settle(250);
  await page.screenshot({ path: SHOTS + "board-01-fill.png" });
  step(
    "a tag picked for a folder with a note that has no value asks first, and writes nothing until it is answered",
    question === "1 note in Launch has no Status. It will be set to “Todo”, its first value, so every card has a column. You can move it from there." &&
      (await text(`${DIR}/boards.json`)) === null &&
      (await text(`${DIR}/Loose idea.md`)) === "A weekly digest of what changed.\n",
    question,
  );
  await dialog.locator('[data-testid="board-fill-confirm"]').click();
  await poll(async () => (await page.locator('[data-testid="board-col"]').count()) > 0);
  step(
    "a folder's menu offers Show as Board…, its dialog the list's tags; agreed to, the note with no value gets the tag's first, boards.json is written and the board opens in its own tab",
    items.includes("Show as Board…") &&
      same(picks, ["Status", "Priority"]) &&
      (await text(`${DIR}/Loose idea.md`)) === "---\nStatus: Todo\n---\nA weekly digest of what changed.\n" &&
      (await text(`${DIR}/boards.json`)) === '{\n  "doklin": "boards",\n  "v": 1,\n  "tag": "Status",\n  "cards": {}\n}\n' &&
      (await activeLabel()) === "Launch" &&
      (await page.locator(".tab.is-active .tab-icon svg rect").count()) === 1 &&
      (await row(DIR).locator('[data-testid="tree-board"]').count()) === 1,
    JSON.stringify({ items, picks, tabs: await tabs() }),
  );
  step(
    "the board's folder, open in the tree before, is shut: its mark in the chevron's place, no rows inside, and its row the active one",
    (await tried(() => poll(shut))) && (await isActive(DIR)),
    JSON.stringify({ rows: await rowsIn(DIR), cls: await row(DIR).getAttribute("class") }),
  );
}

/* 2 — the columns: the list's values in order, then what has no column of
       the tag's (an html document, an unlisted value); a subfolder's notes
       are not cards; other tags show as chips. */
{
  const cols = await columns();
  const chips = await card("Fix the login.md").locator(".board-chip").allInnerTexts();
  await settle(200);
  await page.screenshot({ path: SHOTS + "board-02-columns.png" });
  step(
    "a column per value in the list's order (values matched whatever their case), every note in one; after them an html document with no value and an unlisted value's notes, neither offering + New; no subfolder note; other tags as chips",
    same(cols, [
      ["Todo", ["Loose idea.md", "Write the docs.md"]],
      ["Doing", ["Fix the login.md"]],
      ["Done", ["Ship it.md"]],
      ["No Status", ["Pricing.html"]],
      ["Blocked", ["Old.md"]],
    ]) &&
      (await columnOf("Blocked").evaluate((el) => el.classList.contains("is-unlisted"))) &&
      (await columnOf("Todo").locator('[data-testid="board-new"]').count()) === 1 &&
      (await columnOf("No Status").locator('[data-testid="board-new"]').count()) === 0 &&
      (await columnOf("Blocked").locator('[data-testid="board-new"]').count()) === 0 &&
      same(chips, ["p1"]),
    JSON.stringify({ cols, chips }),
  );
}

/* 3 — a card dragged to another column: its note's tag line is written as a
       tag chip writes it (the list's spelling) and nothing else changes,
       then the column is ranked as it showed. */
{
  await drag("Write the docs.md", "Doing");
  await poll(async () => (await text(`${DIR}/Write the docs.md`)).includes("Doing"));
  await poll(async () => Object.keys(await ranks()).length === 2);
  const cols = await columns();
  step(
    "a card dragged to another column rewrites only its note's tag line, as the list spells it, and ranks that column as it showed",
    (await text(`${DIR}/Write the docs.md`)) === "---\nStatus: Doing\n---\nWhat to write first.\n" &&
      same(await ranks(), { "Fix the login.md": "a0", "Write the docs.md": "a1" }) &&
      same(cols.find((c) => c[0] === "Doing")[1], ["Fix the login.md", "Write the docs.md"]) &&
      same(cols.find((c) => c[0] === "Todo")[1], ["Loose idea.md"]),
    JSON.stringify({ text: await text(`${DIR}/Write the docs.md`), ranks: await ranks(), cols }),
  );
}

/* 4 — within its column: only boards.json changes. */
{
  const note = await text(`${DIR}/Write the docs.md`);
  await drag("Write the docs.md", "Doing", "Fix the login.md");
  await poll(async () => (await ranks())["Write the docs.md"] < (await ranks())["Fix the login.md"]);
  const cols = await columns();
  step(
    "a card moved within its column changes boards.json alone",
    (await text(`${DIR}/Write the docs.md`)) === note &&
      same(cols.find((c) => c[0] === "Doing")[1], ["Write the docs.md", "Fix the login.md"]) &&
      same(await ranks(), { "Fix the login.md": "a0", "Write the docs.md": "Zz" }),
    JSON.stringify({ ranks: await ranks(), cols }),
  );
}

/* 5 — an html document can't change column: it has no tags. And no card
       is dragged to the notes with no value, or to an unlisted value. */
{
  const before = await text(`${DIR}/boards.json`);
  const writes = await page.evaluate(() => window.__board.boardWrites());
  const why = await card("Pricing.html").getAttribute("title");
  await drag("Pricing.html", "Todo");
  await settle(500);
  const cols = await columns();
  step(
    "an html document stays in No Status, and says why",
    same(cols.find((c) => c[0] === "No Status")[1], ["Pricing.html"]) &&
      (await text(`${DIR}/boards.json`)) === before &&
      (await page.evaluate(() => window.__board.boardWrites())) === writes &&
      /html document has no tags/.test(why ?? ""),
    JSON.stringify({ cols, why }),
  );
  const note = await text(`${DIR}/Ship it.md`);
  await drag("Ship it.md", "No Status");
  await settle(400);
  await drag("Ship it.md", "Blocked");
  await settle(400);
  step(
    "a card dragged to the notes with no value, or to an unlisted value, stays where it was: its note and boards.json unchanged",
    same(await columns(), cols) &&
      (await text(`${DIR}/Ship it.md`)) === note &&
      (await text(`${DIR}/boards.json`)) === before &&
      (await page.evaluate(() => window.__board.boardWrites())) === writes,
    JSON.stringify(await columns()),
  );
}

/* 5b — a card lifted adds no column and moves none: the board it is lifted
        from is the board it is put down on. */
{
  const was = await layout();
  const at = await card("Fix the login.md").boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 40, at.y + at.height / 2 + 30, { steps: 5 });
  await settle(150);
  const lifted = (await page.locator(".board.is-dragging").count()) === 1;
  const during = await layout();
  await page.screenshot({ path: SHOTS + "board-05-lifted.png" });
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 5 });
  await page.mouse.up();
  await settle(400);
  step(
    "a card lifted adds no column and moves none",
    lifted && same(during, was) && same(await layout(), was),
    JSON.stringify({ was, during, after: await layout() }),
  );
}

/* 6 — "+ New": a note with the column's value, ranked at its end, opened
       after the board with the caret in its title. */
{
  await columnOf("Todo").locator('[data-testid="board-new"]').click();
  await poll(async () => (await text(`${DIR}/Untitled.md`)) !== null && (await activeLabel()) === "Untitled");
  await poll(async () => (await page.evaluate(() => document.activeElement?.closest(".doc-title") != null)));
  const order = await tabs();
  step(
    "+ New makes a note with the column's value, ranks it at the column's end, and opens it after the board, title first",
    (await text(`${DIR}/Untitled.md`)).startsWith("---\nStatus: Todo\n---\n") &&
      (await ranks())["Loose idea.md"] === "a0" &&
      (await ranks())["Untitled.md"] === "a1" &&
      same(order, ["Ideas", "Launch", "Untitled"]),
    JSON.stringify({ text: await text(`${DIR}/Untitled.md`), ranks: await ranks(), order }),
  );
  await page.locator(".tab.is-active .tab-close").click();
  await poll(async () => (await activeLabel()) === "Launch");
}

/* 7 — the board's row opens its board; a card clicked opens after the
       board, and closing it comes back; ⌘ opens one behind. The tree opens
       the board's folder for none of it. */
{
  await page.locator(".tab", { hasText: "Ideas" }).click();
  await poll(async () => (await activeLabel()) === "Ideas");
  const leftShut = (await shut()) && !(await isActive(DIR));
  await row(DIR).click();
  await poll(async () => (await activeLabel()) === "Launch");
  await settle();
  const fromRow = (await shut()) && (await isActive(DIR)) && same(await tabs(), ["Ideas", "Launch"]);
  await card("Ship it.md").click();
  await poll(async () => (await activeLabel()) === "Ship it");
  await settle();
  const shutForCard = await shut();
  step(
    "the board's row opens its board and stays shut, and a card opened from the board leaves it shut",
    leftShut && fromRow && shutForCard,
    JSON.stringify({ leftShut, fromRow, shutForCard, rows: await rowsIn(DIR) }),
  );
  const opened = await tabs();
  await page.locator(".tab.is-active .tab-close").click();
  await poll(async () => (await activeLabel()) === "Launch");
  await card("Old.md").click({ modifiers: ["Meta"] });
  await poll(async () => (await tabs()).includes("Old"));
  step(
    "a card opens after the board's tab and closing it goes back to the board; ⌘-click opens it behind",
    same(opened, ["Ideas", "Launch", "Ship it"]) && (await activeLabel()) === "Launch" && same(await tabs(), ["Ideas", "Launch", "Old"]),
    JSON.stringify({ opened, now: await tabs() }),
  );
  await page.locator(".tab", { hasText: "Old" }).locator(".tab-close").click();
  await poll(async () => same(await tabs(), ["Ideas", "Launch"]));
}

/* 8 — Group by: asked first about the notes with no value for the other
       tag; cancelled, nothing changes; agreed to, they get its first value,
       its values are the columns, and the ranks stay. Back to a tag every
       note has a value for, nothing is asked. */
{
  const kept = await ranks();
  const fill = page.locator('[data-testid="board-fill-dialog"]');
  await page.locator('[data-testid="board-group"]').click();
  await page.locator(".tree-context-menu button", { hasText: "Priority" }).click();
  const question = await fill.locator('[data-testid="board-fill"]').innerText();
  await fill.locator("button", { hasText: "Cancel" }).click();
  await poll(async () => (await fill.count()) === 0);
  step(
    "Group by a tag some notes have no value for asks first, and cancelled changes nothing",
    question === "4 notes in Launch have no Priority. They will be set to “p1”, its first value, so every card has a column. You can move them from there." &&
      (await boardFile()).tag === "Status" &&
      (await text(`${DIR}/Old.md`)) === "---\nStatus: Blocked\n---\nWaiting on the vendor.\n",
    question,
  );
  await page.locator('[data-testid="board-group"]').click();
  await page.locator(".tree-context-menu button", { hasText: "Priority" }).click();
  await fill.locator('[data-testid="board-fill-confirm"]').click();
  await poll(async () => (await boardFile())?.tag === "Priority");
  await poll(async () => (await columns()).some((c) => c[0] === "p1"));
  const cols = await columns();
  await page.locator('[data-testid="board-group"]').click();
  await page.locator(".tree-context-menu button", { hasText: "Status" }).click();
  await poll(async () => (await boardFile())?.tag === "Status");
  step(
    "agreed to, the notes with none get the other tag's first value, its values are the columns, and the ranks stay; a tag every note has asks nothing",
    same(cols, [
      ["p1", ["Write the docs.md", "Fix the login.md", "Loose idea.md", "Untitled.md", "Old.md"]],
      ["p2", ["Ship it.md"]],
      ["p3", []],
      ["No Priority", ["Pricing.html"]],
    ]) &&
      (await text(`${DIR}/Old.md`)) === "---\nStatus: Blocked\nPriority: p1\n---\nWaiting on the vendor.\n" &&
      (await fill.count()) === 0 &&
      same(await ranks(), kept),
    JSON.stringify(cols),
  );
}

/* 9 — a right-click on a card is the sidebar's menu for its file, the
       board's folder still shut; its Rename… opens the note after the board
       with the title selected, and the new name keeps the card's place. */
{
  await poll(async () => (await columns()).some((c) => c[0] === "Doing"));
  await card("Fix the login.md").click({ button: "right" });
  await poll(async () => (await page.locator(".tree-context-menu").count()) === 1);
  const items = await menuItems();
  await settle();
  const shutForMenu = await shut();
  await page.locator(".tree-context-menu button", { hasText: "Rename…" }).click();
  await poll(async () => (await activeLabel()) === "Fix the login");
  const selected = await tried(() =>
    poll(() =>
      page.evaluate(() => {
        const el = document.activeElement;
        return (
          el instanceof HTMLTextAreaElement &&
          el.closest(".doc-title") != null &&
          el.value === "Fix the login" &&
          el.selectionStart === 0 &&
          el.selectionEnd === el.value.length
        );
      }),
    ),
  );
  await page.keyboard.type("Fix sign-in");
  await poll(async () => (await ranks())["Fix sign-in.md"] === "a0");
  await poll(async () => (await tabs()).includes("Fix sign-in"));
  const order = await tabs();
  await page.locator(".tab.is-active .tab-close").click();
  await poll(async () => (await activeLabel()) === "Launch");
  await poll(async () => (await columns()).find((c) => c[0] === "Doing")?.[1].includes("Fix sign-in.md"));
  step(
    "a card's right-click is the sidebar's file menu, the board's folder still shut; Rename… opens the note after the board with its title selected, and the new name keeps its card's place",
    items.includes("Rename…") &&
      !items.some((i) => /board/i.test(i)) &&
      shutForMenu &&
      selected &&
      same(order, ["Ideas", "Launch", "Fix sign-in"]) &&
      !("Fix the login.md" in (await ranks())) &&
      same((await columns()).find((c) => c[0] === "Doing")[1], ["Write the docs.md", "Fix sign-in.md"]),
    JSON.stringify({ items, shutForMenu, selected, order, ranks: await ranks() }),
  );
}

/* 10 — another device's write shows without a reload. */
{
  const next = JSON.parse(await text(`${DIR}/boards.json`));
  next.cards["Write the docs.md"].rank = "a5";
  await page.evaluate(
    ([p, t]) => window.__board.synced(p, t),
    [`${DIR}/boards.json`, JSON.stringify(next, null, 2) + "\n"],
  );
  await poll(async () => same((await columns()).find((c) => c[0] === "Doing")?.[1], ["Fix sign-in.md", "Write the docs.md"]));
  step("another device's write to boards.json shows on the board", true);
}

/* 11 — a tag renamed rewrites every board grouped by it. */
{
  await card("Ship it.md").click();
  await poll(async () => (await activeLabel()) === "Ship it");
  const pane = page.locator(".editor-pane.is-focused");
  await pane.locator('[data-testid="tag-chip-Status"]').click();
  await page.locator(".tag-menu").getByRole("menuitem", { name: "Edit Status…", exact: true }).click();
  const dialog = page.locator('[data-testid="tag-edit-dialog"]');
  await dialog.locator('[data-testid="tag-edit-name"]').fill("Stage");
  await dialog.locator('[data-testid="tag-edit-save"]').click();
  await poll(async () => (await boardFile())?.tag === "Stage", 8000);
  await page.locator(".tab.is-active .tab-close").click();
  await poll(async () => (await activeLabel()) === "Launch");
  await poll(async () => (await columns()).some((c) => c[0] === "No Stage"));
  step(
    "a tag renamed rewrites the boards grouped by it, and their columns follow",
    (await boardFile()).tag === "Stage" && (await columns()).some((c) => c[0] === "Doing"),
    JSON.stringify(await columns()),
  );
}

/* 12 — the folder renamed takes its board, and its tab, along. */
{
  await row(DIR).click({ button: "right" });
  await page.locator(".tree-context-menu button", { hasText: "Rename…" }).click();
  const input = page.locator('.sidebar input[aria-label^="Rename"]');
  await poll(async () => (await input.count()) === 1);
  await input.fill("Launch 2");
  await input.press("Enter");
  DIR = `${ROOT}/Launch 2`;
  await poll(async () => (await tried(() => activeLabel())) === "Launch 2");
  await poll(async () => (await columns()).some((c) => c[0] === "Doing"));
  step(
    "a folder renamed takes its boards.json, and its board's tab follows",
    (await text(`${DIR}/boards.json`)) !== null && (await text(`${ROOT}/Launch/boards.json`)) === null,
    JSON.stringify(await tabs()),
  );
}

/* 13 — *Show as Folder*: the file goes, the tab closes, the folder is a
       folder again, open in the tree. */
{
  await page.locator('[data-testid="board-show-folder"]').click();
  await poll(async () => (await text(`${DIR}/boards.json`)) === null);
  await poll(async () => !(await tabs()).includes("Launch 2"));
  await poll(async () => (await row(DIR).locator('[data-testid="tree-board"]').count()) === 0);
  const open = await tried(() =>
    poll(async () => (await row(DIR).locator(".tree-chevron").count()) === 1 && (await rowsIn(DIR)) > 0),
  );
  await row(DIR).click({ button: "right" });
  const items = await menuItems();
  await page.keyboard.press("Escape");
  step(
    "Show as Folder deletes boards.json and closes the board's tab; the folder is open in the tree and offers Show as Board… again",
    open && items.includes("Show as Board…") && !items.includes("Show as Folder"),
    JSON.stringify({ open, items }),
  );
}

/* 14 — a folder shut in the tree when it became a board opens when the
       sidebar's *Show as Folder* makes it a folder again. */
{
  await row(DIR).click();
  await poll(async () => (await rowsIn(DIR)) === 0);
  await row(DIR).click({ button: "right" });
  await page.locator(".tree-context-menu button", { hasText: "Show as Board…" }).click();
  const dialog = page.locator('[data-testid="board-show-dialog"]');
  await poll(async () => (await dialog.count()) === 1);
  // Status is called Stage since 11.
  await dialog.locator('[data-testid="board-tag-pick"]', { hasText: "Stage" }).click();
  await poll(async () => (await activeLabel()) === "Launch 2");
  await poll(shut);
  await row(DIR).click({ button: "right" });
  await page.locator(".tree-context-menu button", { hasText: "Show as Folder" }).click();
  await poll(async () => (await text(`${DIR}/boards.json`)) === null);
  const open = await tried(() =>
    poll(async () => (await row(DIR).locator(".tree-chevron").count()) === 1 && (await rowsIn(DIR)) > 0),
  );
  step(
    "a folder shut when it became a board opens when the sidebar's Show as Folder makes it a folder again",
    open && !(await tabs()).includes("Launch 2"),
    JSON.stringify({ open, rows: await rowsIn(DIR), tabs: await tabs() }),
  );
}

/* 15 — a tag made from *Show as Board…*: no note has a value for it, so the
        same question comes before the board, and every note gets its first. */
{
  await row(DIR).click({ button: "right" });
  await page.locator(".tree-context-menu button", { hasText: "Show as Board…" }).click();
  const dialog = page.locator('[data-testid="board-show-dialog"]');
  await poll(async () => (await dialog.count()) === 1);
  await dialog.locator('[data-testid="board-new-tag"]').click();
  const made = page.locator('[data-testid="tag-new-dialog"]');
  await made.locator('[data-testid="tag-new-name"]').fill("Size");
  await made.locator('[data-testid="tag-new-values"]').fill("S\nM");
  await made.locator('[data-testid="tag-new-create"]').click();
  const question = await dialog.locator('[data-testid="board-fill"]').innerText();
  const unwritten = (await text(`${DIR}/boards.json`)) === null && !(await text(`${DIR}/Ship it.md`)).includes("Size");
  await dialog.locator('[data-testid="board-fill-confirm"]').click();
  await poll(async () => (await boardFile())?.tag === "Size");
  await poll(async () => (await columns()).some((c) => c[0] === "S"));
  const cols = await columns();
  step(
    "a tag made from Show as Board… asks before the board is made, and every note gets its first value",
    question === "6 notes in Launch 2 have no Size. They will be set to “S”, its first value, so every card has a column. You can move them from there." &&
      unwritten &&
      same(
        cols.map((c) => [c[0], c[1].length]),
        [
          ["S", 6],
          ["M", 0],
          ["No Size", 1],
        ],
      ) &&
      (await text(`${DIR}/Ship it.md`)).includes("Size: S"),
    JSON.stringify({ question, cols }),
  );
}

step("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
