// Drives a table in its note in the REAL App (split.html boots <App/> over
// an in-memory IPC stub with a /docs workspace): a table wider than the text
// growing into both margins (src/tablePane.ts), the shadows where more of it
// lies sideways, the block handle beside a table and never on it
// (src/blockHandle.ts), the header row's copy at the top of the pane and a
// press on it, the room beside the comments, a table in a list, a table
// shown as a sheet, and a long table's rows drawn only near what the pane
// shows (src/tableFit.ts). Needs the repo-root vite dev server (port 1420, or
// PORT). ENGINE=webkit runs it in the engine the apps have; the default is
// Chromium.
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
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

async function poll(fn, timeout = 8000, every = 100) {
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

const WEBKIT = process.env.ENGINE === "webkit";
const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROMIUM ?? (existsSync(RUNNER_CHROMIUM) ? RUNNER_CHROMIUM : undefined);
const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
// A page of its own for each note: the app remembers the tabs of the last.
let page;
const fresh = async () => {
  await page?.context().close();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  page.on("pageerror", (e) => {
    console.log("PAGEERROR:", e.message);
    step("no page error", false, e.message);
  });
};
const MOD = process.platform === "darwin" ? "Meta" : "Control";
/** The room a table keeps clear at the note's right edge (GUTTER in
 *  src/tablePane.ts). At its left edge it keeps the lane its block handle
 *  stands in too: what App.css says (`lane` in `places`). */
const GUTTER = 24;

const HEADS = ["Task", "Owner", "Status", "Due", "Area", "Reviewer", "Estimate", "Ticket", "Notes", "Updated"];
const line = (i) => [`Pricing page copy ${i + 1}`, "Maya", "In review", "12 Dec", "Website", "Jonas", "2 days", `WEB-${200 + i}`, i % 4 === 0 ? "Waiting on legal for the refund line" : "", "3 Dec"];
const table = (cols, rows, indent = "") =>
  [`| ${HEADS.slice(0, cols).join(" | ")} |`, `|${" --- |".repeat(cols)}`, ...Array.from({ length: rows }, (_, i) => `| ${line(i).slice(0, cols).join(" | ")} |`)].map((l) => indent + l).join("\n");
const filler = (n) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} of the plan, long enough to take a line of its own on the page.`).join("\n\n");
// Three columns fit the text; seven are wider than it and fit the pane; ten
// are wider than the pane; the last table is in a list.
const NOTE = `# Wide\n\nThree columns:\n\n${table(3, 3)}\n\nSeven columns:\n\n${table(7, 4)}\n\nTen columns:\n\n${table(10, 60)}\n\n${filler(14)}\n\n- In a list:\n\n${table(10, 2, "  ")}\n\nThe end.\n`;
const LONG_ROWS = 600;
// Every third row holds a note that takes several lines: a row's height is
// not known until it is drawn.
const WORDY = "Waiting on legal for the refund line, and then on the design review that Maya asked for last week before it can ship";
const LONG = `# Long\n\n## The start\n\nBefore the table, a way [to the end](#the-end).\n\n| Row | Name | Note |\n| --- | --- | --- |\n${Array.from({ length: LONG_ROWS }, (_, i) => `| ${i + 1} | Name ${i + 1} | ${i % 3 === 2 ? WORDY : `Note ${i + 1}`} |`).join("\n")}\n\n## The end\n\nAfter the table.\n\n${filler(30)}\n`;

const PANE = '.editor-pane[data-side="left"] .editor-wrap';
const openNote = async (note, tables, extra = {}) => {
  await fresh();
  await page.goto(`http://localhost:${process.env.PORT ?? 1420}/verify-harness/split.html`);
  await poll(async () => (await page.locator(".milkdown .ProseMirror").count()) === 1);
  await page.evaluate(
    ([note, extra]) => {
      window.__fs.set("/docs/third.md", note);
      for (const [path, text] of Object.entries(extra)) window.__fs.set(path, text);
    },
    [note, extra],
  );
  await page.locator('[data-tree-path="/docs/third.md"]').click();
  await poll(async () => (await page.locator(`${PANE} .milkdown .dk-table`).count()) === tables);
  await settle();
};
/** Two frames: what a size or a scroll started has been drawn. */
const settle = async (ms = 250) => {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await sleep(ms);
};

// Where each table of the note stands: its block (the text's column) and
// its room, as how far each is from the edges of the note's own room (the
// box the tables may grow in), and what lies over it.
const places = () =>
  page.evaluate((PANE) => {
    const pane = document.querySelector(PANE);
    const note = pane.querySelector(".milkdown");
    const set = getComputedStyle(note);
    const box = note.getBoundingClientRect();
    const left = box.left + parseFloat(set.paddingLeft) + parseFloat(set.borderLeftWidth);
    const right = box.right - parseFloat(set.paddingRight) - parseFloat(set.borderRightWidth);
    const round = (n) => Math.round(n * 10) / 10;
    const first = pane.querySelector(".dk-table");
    return {
      sideways: pane.scrollWidth - pane.clientWidth,
      room: round(right - left),
      lane: first ? parseFloat(getComputedStyle(first).getPropertyValue("--dk-table-clear-left")) : NaN,
      tables: [...pane.querySelectorAll(".dk-table")].map((block) => {
        const b = block.getBoundingClientRect();
        const r = block.querySelector(":scope > .dk-table-room").getBoundingClientRect();
        const scroller = block.querySelector(".dk-table-scroller");
        const over = block.querySelector(":scope > .dk-table-room > .dk-table-over");
        return {
          block: [round(b.left - left), round(right - b.right)],
          room: [round(r.left - left), round(right - r.right)],
          wide: round(block.querySelector("table").getBoundingClientRect().width),
          scrolls: scroller.scrollWidth - scroller.clientWidth > 1,
          over: over ? ["more-before", "more-after", "is-stuck"].filter((c) => over.classList.contains(c)).join(" ") : "",
        };
      }),
    };
  }, PANE);
const scrollTable = async (n, left) => {
  await page.evaluate(([PANE, n, left]) => (document.querySelectorAll(`${PANE} .dk-table-scroller`)[n].scrollLeft = left), [PANE, n, left]);
  await settle();
};
const scrollPane = async (top) => {
  await page.evaluate(([PANE, top]) => (document.querySelector(PANE).scrollTop = top), [PANE, top]);
  await settle();
};
/** How far the pane is scrolled when the top of table `n` is `under` px
 *  above the pane's top. */
const topOf = (n, under = 0) =>
  page.evaluate(
    ([PANE, n, under]) => {
      const pane = document.querySelector(PANE);
      return Math.round(pane.scrollTop + pane.querySelectorAll(".dk-table table")[n].getBoundingClientRect().top - pane.getBoundingClientRect().top + under);
    },
    [PANE, n, under],
  );
// Crepe's block handle, against table `n`: whether it shows, how far it is
// from the table's left edge, how far its middle is from the middle of the
// table's first row, whether it is whole in the pane, and whether it lies
// on what shows of the table.
const handle = (n) =>
  page.evaluate(
    ([PANE, n]) => {
      const pane = document.querySelector(PANE);
      const el = pane.querySelector(".milkdown-block-handle");
      const block = pane.querySelectorAll(".dk-table")[n];
      const h = el.getBoundingClientRect();
      const room = block.querySelector(":scope > .dk-table-room").getBoundingClientRect();
      const table = block.querySelector("table").getBoundingClientRect();
      const row = block.querySelector("table").rows[0].getBoundingClientRect();
      const at = pane.getBoundingClientRect();
      const left = Math.max(room.left, table.left);
      const right = Math.min(room.right, table.right);
      return {
        shown: el.dataset.show === "true",
        gap: Math.round(left - h.right),
        middle: Math.round((h.top + h.bottom) / 2 - (row.top + row.bottom) / 2),
        whole: h.left >= at.left && h.right <= at.left + pane.clientWidth,
        on: h.right > left && h.left < right && h.bottom > table.top && h.top < table.bottom,
      };
    },
    [PANE, n],
  );
/** The pointer over a cell of table `n`, long enough for the handle. */
const over = async (n, row = 1, col = 1) => {
  await page.locator(`${PANE} .dk-table`).nth(n).locator(`tbody > tr:nth-child(${row + 1}) > :nth-child(${col + 1})`).hover();
  await settle(400);
};
// The header row's copy of table `n`: whether it shows, where, and its
// cells against the cells of the table's own columns under it.
const head = (n) =>
  page.evaluate(
    ([PANE, n]) => {
      const pane = document.querySelector(PANE);
      const block = pane.querySelectorAll(".dk-table")[n];
      const box = block.querySelector(".dk-table-head");
      if (!box) return null;
      const at = pane.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const room = block.querySelector(".dk-table-room").getBoundingClientRect();
      const copies = [...box.querySelectorAll(".dk-table-head-row > *")];
      // A row of the table that is in view now, to stand the copy against.
      const row = [...block.querySelectorAll("tbody > tr")].find((tr) => tr.getBoundingClientRect().top > b.bottom + 4);
      const cells = row ? [...row.children] : [];
      return {
        shown: getComputedStyle(box).visibility === "visible",
        top: Math.round(b.top - at.top),
        within: b.left >= room.left - 0.5 && b.right <= room.right + 0.5,
        words: copies.map((c) => c.textContent),
        aligned: copies.length === cells.length && copies.every((c, i) => Math.abs(c.getBoundingClientRect().left - cells[i].getBoundingClientRect().left) <= 1 && Math.abs(c.getBoundingClientRect().width - cells[i].getBoundingClientRect().width) <= 1),
        look: copies.length > 0 && cells.length > 0 ? [getComputedStyle(copies[0]).fontSize, getComputedStyle(copies[0]).fontWeight] : null,
      };
    },
    [PANE, n],
  );
const selection = () =>
  page.evaluate((PANE) => {
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    const el = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
    const cell = el?.closest("td, th");
    const row = cell?.parentElement;
    const pane = document.querySelector(PANE);
    const box = row?.getBoundingClientRect();
    const at = pane.getBoundingClientRect();
    return {
      cell: cell ? cell.textContent : null,
      row: row ? [...row.parentElement.children].indexOf(row) : -1,
      table: cell ? [...pane.querySelectorAll(".dk-table")].indexOf(cell.closest(".dk-table")) : -1,
      inView: box ? box.bottom > at.top && box.top < at.bottom : false,
    };
  }, PANE);

/* ---------- A table wider than the text ---------- */

await openNote(NOTE, 4);
let at = await places();
let [fits, grows, scrolls, listed] = at.tables;
step("a table no wider than the text stands in the text's column", near(fits.room[0], fits.block[0]) && near(fits.room[1], fits.block[1]) && !fits.scrolls && fits.over === "", JSON.stringify(fits));
step(
  "a table wider than the text grows evenly into both margins, and does not scroll while the pane has room",
  grows.block[0] - grows.room[0] > 4 &&
    near(grows.block[0] - grows.room[0], grows.block[1] - grows.room[1]) &&
    near(at.room - grows.room[0] - grows.room[1], grows.wide) &&
    grows.room[0] >= at.lane &&
    !grows.scrolls &&
    grows.over === "",
  JSON.stringify([at.room, grows]),
);
step(
  `a table wider than the pane stops ${GUTTER} px from the right edge and the handle's lane from the left, and scrolls sideways, with a shadow where more of it lies`,
  at.lane > GUTTER && near(scrolls.room[0], at.lane) && near(scrolls.room[1], GUTTER) && scrolls.scrolls && scrolls.over === "more-after",
  JSON.stringify([at.lane, scrolls]),
);
step("a table in a list stays in its own block, and scrolls there", near(listed.room[0], listed.block[0]) && near(listed.room[1], listed.block[1]) && listed.scrolls && listed.over === "more-after", JSON.stringify(listed));
same("the pane itself never scrolls sideways", at.sideways, 0);
await page.screenshot({ path: `${SHOTS}/table-wide-01.png` });

// The block handle stands beside each table, in the lane, on its first row.
const beside = [];
for (const n of [0, 1, 2]) {
  await over(n, 2, 1);
  beside.push(await handle(n));
}
step(
  "the block handle stands beside a table: whole, left of its edge, on its first row, never on the table",
  beside.every((h) => h.shown && h.whole && !h.on && h.gap >= 8 && Math.abs(h.middle) <= 1),
  JSON.stringify(beside),
);
await page.screenshot({ path: `${SHOTS}/table-wide-01-handle.png` });
await page.mouse.move(5, 5);
await scrollPane(0);

await scrollTable(2, 120);
same("scrolled sideways, a shadow at both ends", (await places()).tables[2].over, "more-before more-after");
await scrollTable(2, 100000);
same("at its end, a shadow only where it began", (await places()).tables[2].over, "more-before");
// The bar that adds a column stands past the table's end: in the gutter.
await page.locator(`${PANE} .dk-table`).nth(2).locator("tbody tr:nth-child(3) > :last-child").hover();
await settle();
const bar = await page.evaluate((PANE) => {
  const el = [...document.querySelectorAll(".table-tools .table-add.is-column")].find((b) => !b.hidden && getComputedStyle(b).display !== "none");
  if (!el) return null;
  const pane = document.querySelector(PANE);
  const r = el.getBoundingClientRect();
  return { cut: r.right - (pane.getBoundingClientRect().left + pane.clientWidth), wide: r.width };
}, PANE);
step("the bar that adds a column is whole, past the table's end", !!bar && bar.wide > 0 && bar.cut <= 0, JSON.stringify(bar));
await page.mouse.move(5, 5);
await scrollTable(2, 0);
await scrollPane(0);

// A narrower window: the same tables, looked at again.
await page.setViewportSize({ width: 1000, height: 800 });
await settle(400);
at = await places();
[fits, grows, scrolls] = at.tables;
// The margin there is narrower than the handle's lane: a table grows to the
// right alone.
step(
  "in a narrower window the table that had room reaches the right edge, keeps the handle's lane on the left, and scrolls",
  near(grows.room[0], Math.min(grows.block[0], at.lane)) &&
    near(grows.room[1], GUTTER) &&
    grows.scrolls &&
    grows.over === "more-after" &&
    near(fits.room[0], fits.block[0]) &&
    near(scrolls.room[0], Math.min(scrolls.block[0], at.lane)) &&
    at.sideways === 0,
  JSON.stringify(at),
);
await over(2, 2, 1);
const narrow = await handle(2);
step("…and the handle still stands beside it, whole, not on it", narrow.shown && narrow.whole && !narrow.on && narrow.gap >= 8 && Math.abs(narrow.middle) <= 1, JSON.stringify(narrow));
await page.mouse.move(5, 5);
await scrollPane(0);
// Wherever the note's margin is its side padding alone, a block's handle
// stands in that padding, whole: in this window, at full width, and in a
// window so small the note has less room above and under it.
const textHandle = async () => {
  await page.locator(`${PANE} .ProseMirror > p`).first().hover();
  await settle(400);
  return page.evaluate((PANE) => {
    const pane = document.querySelector(PANE);
    const h = pane.querySelector(".milkdown-block-handle");
    const r = h.getBoundingClientRect();
    const at = pane.getBoundingClientRect();
    return h.dataset.show === "true" && r.left >= at.left && r.right <= at.left + pane.clientWidth;
  }, PANE);
};
const wholes = [await textHandle()];
await page.evaluate(() => document.documentElement.setAttribute("data-full-width", ""));
await page.mouse.move(5, 5);
await settle(400);
wholes.push(await textHandle());
await page.evaluate(() => document.documentElement.removeAttribute("data-full-width"));
await page.setViewportSize({ width: 700, height: 800 });
await page.mouse.move(5, 5);
await settle(400);
wholes.push(await textHandle());
await page.setViewportSize({ width: 1000, height: 800 });
same("a paragraph's handle is whole in the pane: a narrower window, full width, a small window", wholes, [true, true, true]);
await page.mouse.move(5, 5);
await scrollPane(0);
await page.setViewportSize({ width: 1280, height: 800 });
await settle(400);
at = await places();
step("…and has its room back in the wider one", !at.tables[1].scrolls && at.tables[1].over === "" && at.tables[1].block[0] - at.tables[1].room[0] > 4, JSON.stringify(at.tables[1]));

/* ---------- The header row stays in view ---------- */

same("the header row in view: nothing over it", (await head(2))?.shown ?? false, false);
await scrollPane(await topOf(2, 300));
let copy = await head(2);
step(
  "the header row scrolled past the top: its copy is at the top of the pane, over the table's own columns",
  !!copy && copy.shown && near(copy.top, 0) && copy.within && copy.aligned && JSON.stringify(copy.words) === JSON.stringify(HEADS),
  JSON.stringify(copy),
);
await page.screenshot({ path: `${SHOTS}/table-wide-02-header.png` });
await scrollTable(2, 150);
copy = await head(2);
step("the copy moves sideways with the table, and stays inside the table's room", !!copy && copy.shown && copy.within && copy.aligned, JSON.stringify(copy));
same("…with the shadows over it", (await places()).tables[2].over, "more-before more-after is-stuck");
await page.screenshot({ path: `${SHOTS}/table-wide-03-sideways.png` });
await scrollTable(2, 0);

// The row under the pointer is tinted.
const body = page.locator(`${PANE} .dk-table`).nth(2).locator("tbody > tr");
const tint = async (row) => body.nth(row).locator(":scope > :first-child").evaluate((el) => getComputedStyle(el).backgroundColor);
const rowInView = await page.evaluate((PANE) => {
  const pane = document.querySelector(PANE).getBoundingClientRect();
  const rows = [...document.querySelectorAll(`${PANE} .dk-table`)[2].querySelectorAll("tbody > tr")];
  return rows.findIndex((tr) => tr.getBoundingClientRect().top > pane.top + 120);
}, PANE);
const plain = await tint(rowInView);
await body.nth(rowInView).locator(":scope > :nth-child(2)").hover();
await settle(100);
step("the row under the pointer is tinted, and no other", (await tint(rowInView)) !== plain && (await tint(rowInView + 1)) === plain, `${plain} / ${await tint(rowInView)}`);
await page.mouse.move(5, 5);

// A press on the copy goes to the header row's cell.
const copied = page.locator(`${PANE} .dk-table`).nth(2).locator(".dk-table-head-row > *");
await copied.nth(1).click();
await settle(400);
let sel = await selection();
step("a press on the copy puts the caret in that cell of the header row, in view", sel.table === 2 && sel.row === 0 && sel.cell === "Owner" && sel.inView, JSON.stringify(sel));
await page.keyboard.type("s");
await settle();
await scrollPane(await topOf(2, 300));
same("with the caret in the header row, no copy lies over the table", (await head(2))?.shown ?? false, false);
await body.nth(rowInView).locator(":scope > :nth-child(1)").click();
await settle();
copy = await head(2);
step("the caret elsewhere: the copy is back, and says what the header row now says", !!copy && copy.shown && copy.words[1] === "Owners" && copy.aligned, JSON.stringify(copy));

/* ---------- As a sheet ---------- */

await body.nth(rowInView).locator(":scope > :nth-child(2)").hover();
await settle();
await page.locator(".table-open").click();
await poll(() => page.evaluate((PANE) => !!document.querySelector(`${PANE} .ProseMirror.dk-sheet-on`), PANE));
await settle(400);
const sheet = await page.evaluate((PANE) => {
  const block = document.querySelector(`${PANE} .dk-table.dk-sheet`);
  const room = block?.querySelector(".dk-table-room");
  const over = room?.querySelector(":scope > .dk-table-over");
  return block ? { margins: [room.style.marginLeft, room.style.marginRight], over: over ? getComputedStyle(over).display : "none" } : null;
}, PANE);
same("as a sheet the table has no room of the note's, and nothing of the note's over it", sheet, { margins: ["", ""], over: "none" });
await page.locator(`${PANE.replace(" .editor-wrap", "")} .sheet-bar-note`).click();
await poll(() => page.evaluate((PANE) => !document.querySelector(`${PANE} .ProseMirror.dk-sheet-on`), PANE));
await settle(400);
at = await places();
step("back in the note it stands as it did", near(at.tables[2].room[0], at.lane) && near(at.tables[2].room[1], GUTTER) && at.tables[2].scrolls, JSON.stringify(at.tables[2]));

/* ---------- Beside the comments ---------- */

const NOTED = NOTE.replace("Three columns:", "{==Three columns:==}{>>#wide1<<}");
await openNote(NOTED, 4, { "/docs/third.meta.jsonl": `{"t":"mthread","id":"wide1","comments":[{"author":"Studio","at":1782900000000,"body":"Are these all the tables?"}]}\n` });
await poll(() => page.evaluate((PANE) => document.querySelector(PANE).classList.contains("has-comments"), PANE));
await settle(400);
at = await places();
const rail = await page.evaluate((PANE) => {
  const pane = document.querySelector(PANE);
  const card = pane.querySelector(".comment-card").getBoundingClientRect();
  const wide = pane.querySelectorAll(".dk-table")[2].querySelector(".dk-table-room").getBoundingClientRect();
  return { clear: Math.round(card.left - wide.right), left: Math.round(wide.left - pane.getBoundingClientRect().left) };
}, PANE);
step(
  "beside the comments a wide table grows to the comments' column and no further",
  near(at.tables[2].room[0], Math.min(at.tables[2].block[0], at.lane)) && near(at.tables[2].room[1], GUTTER) && at.tables[2].scrolls && rail.clear >= GUTTER && at.sideways === 0,
  JSON.stringify([at.tables[2], rail]),
);
await page.screenshot({ path: `${SHOTS}/table-wide-04-comments.png` });

/* ---------- A long table ---------- */

await openNote(LONG, 1);
const rows = () =>
  page.evaluate((PANE) => {
    const pane = document.querySelector(PANE);
    const at = pane.getBoundingClientRect();
    const all = [...pane.querySelectorAll(".dk-table tbody > tr")];
    const kept = all.map((tr, i) => (tr.classList.contains("dk-row-kept") ? i : -1)).filter((i) => i >= 0);
    const seen = all.map((tr, i) => [tr.getBoundingClientRect(), i]).filter(([r]) => r.bottom > at.top && r.top < at.bottom).map(([, i]) => i);
    return { kept: kept.length, first: kept[0] ?? -1, last: kept[kept.length - 1] ?? -1, seen: [seen[0] ?? -1, seen[seen.length - 1] ?? -1], top: Math.round(pane.scrollTop) };
  }, PANE);
let drawn = await rows();
step("a long table's rows are kept drawn near what the pane shows, not all of them", drawn.first === 0 && drawn.last >= drawn.seen[1] && drawn.kept < LONG_ROWS / 3, JSON.stringify(drawn));
// Its top past the pane's, the handle stays with the first row, out of
// view: it never turns over to the table's end, or lies on the rows.
await scrollPane(await topOf(0, 300));
const mid = await page.evaluate((PANE) => {
  const at = document.querySelector(PANE).getBoundingClientRect();
  const cell = document.elementFromPoint(document.querySelector(`${PANE} .dk-table table`).getBoundingClientRect().left + 60, at.top + at.height / 2);
  const r = cell.getBoundingClientRect();
  return { x: r.left + 10, y: r.top + r.height / 2 };
}, PANE);
await page.mouse.move(mid.x, mid.y);
await settle(400);
const high = await handle(0);
step("a long table's handle, its top past the pane's, is on no row of it", high.shown && !high.on && Math.abs(high.middle) <= 1, JSON.stringify(high));
await page.mouse.move(5, 5);
// A jump to the middle: the rows there are drawn, and the pane stays
// where it was put.
const middle = await page.evaluate((PANE) => Math.round(document.querySelector(PANE).scrollHeight / 2), PANE);
await scrollPane(middle);
drawn = await rows();
step("after a jump the rows in view are the ones kept drawn", drawn.first <= drawn.seen[0] && drawn.last >= drawn.seen[1] && drawn.first > 0 && drawn.kept < LONG_ROWS / 3, JSON.stringify([middle, drawn]));
// From the end, up in steps as a trackpad sends them: rows never drawn are
// drawn above what is in view, and are not the height they were taken for,
// yet the row in the middle of the pane moves by the step, every time.
await scrollPane(
  await page.evaluate((PANE) => {
    const pane = document.querySelector(PANE);
    const at = pane.getBoundingClientRect();
    return Math.round(pane.scrollTop + pane.querySelector(".dk-table table").getBoundingClientRect().bottom - at.top - at.height / 2);
  }, PANE),
);
const slips = await page.evaluate(async (PANE) => {
  const pane = document.querySelector(PANE);
  const at = pane.getBoundingClientRect();
  const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const STEP = 150;
  const off = [];
  let steps = 0;
  let grew = 0;
  for (let i = 0; i < 90; i++) {
    const row = document.elementFromPoint(pane.querySelector(".dk-table table").getBoundingClientRect().left + 40, at.top + at.height / 2)?.closest("tr");
    if (!row) {
      await frame();
      continue;
    }
    const top = row.getBoundingClientRect().top;
    const height = pane.scrollHeight;
    pane.scrollTop -= STEP;
    await frame();
    const moved = Math.round(row.getBoundingClientRect().top - top);
    steps++;
    if (pane.scrollHeight !== height) grew++;
    if (Math.abs(moved - STEP) > 2) off.push(moved);
  }
  return { steps, grew: grew > 0, off };
}, PANE);
step("scrolled up from the end in steps, what is in view moves by the step every time, though the rows drawn above it change the note's height", slips.steps > 60 && slips.grew && slips.off.length === 0, JSON.stringify(slips));
await scrollPane(middle);
copy = await head(0);
step("its header row's copy is at the top", !!copy && copy.shown && near(copy.top, 0) && copy.aligned && JSON.stringify(copy.words) === JSON.stringify(["Row", "Name", "Note"]), JSON.stringify(copy));

// A caret sent to a row far off lands in that row: typed in the middle,
// gone to the top, and brought back by an undo.
drawn = await rows();
const target = Math.round((drawn.seen[0] + drawn.seen[1]) / 2);
await page.locator(`${PANE} .dk-table tbody > tr`).nth(target).locator(":scope > :nth-child(2)").click();
await page.keyboard.type("!");
await settle();
await scrollPane(0);
await page.keyboard.press(`${MOD}+z`);
await settle(500);
sel = await selection();
step("an undo from far away puts the caret back in its row, in view", sel.row === target && sel.cell === `Name ${target}` && sel.inView, JSON.stringify([target, sel]));
await page.keyboard.type("?");
await settle();
const typed = await page.locator(`${PANE} .dk-table tbody > tr`).nth(target).locator(":scope > :nth-child(2)").textContent();
step("…and what is typed next goes into that cell", typed.includes("?") && typed.replace("?", "") === `Name ${target}`, typed);

// The place a note is left at is kept by what is at the top of its pane:
// it comes back to the same rows, though this time the rows above them
// have never been drawn and are not the height they will be.
const topRow = () =>
  page.evaluate((PANE) => {
    const pane = document.querySelector(PANE);
    const edge = pane.getBoundingClientRect().top;
    const rows = [...pane.querySelectorAll(".dk-table tbody > tr")];
    const row = rows.findIndex((tr) => tr.getBoundingClientRect().bottom > edge);
    return row < 0 ? null : { row, above: Math.round(edge - rows[row].getBoundingClientRect().top) };
  }, PANE);
await scrollPane(await page.evaluate((PANE) => Math.round(document.querySelector(PANE).scrollHeight * 0.7), PANE));
await settle(400);
const left = await topRow();
await page.locator('[data-tree-path="/docs/other.md"]').click();
await poll(async () => (await page.locator(`${PANE} .milkdown .dk-table`).count()) === 0);
await settle(300);
await page.locator('[data-tree-path="/docs/third.md"]').click();
await poll(async () => (await page.locator(`${PANE} .milkdown .dk-table`).count()) === 1);
await settle(1200);
const back = await topRow();
step("left in the middle of the long table and come back to, the note is at the same rows", !!left && !!back && left.row > 100 && back.row === left.row && near(back.above, left.above), JSON.stringify([left, back]));

// A scroll that travels to something past the long table arrives at it,
// though the rows it passes are drawn on the way and are not the height
// they were taken for when it set out (glideTo, src/panePlace.ts). The
// note was just mounted again: none of the rows on the way was ever drawn.
const arrived = async () => {
  let last = -1;
  await poll(async () => {
    const top = await page.evaluate((PANE) => document.querySelector(PANE).scrollTop, PANE);
    const still = top === last;
    last = top;
    return still;
  }, 8000, 350);
  await settle(300);
};
const under = (selector, text) =>
  page.evaluate(
    ([PANE, selector, text]) => {
      const pane = document.querySelector(PANE);
      const el = [...pane.querySelectorAll(selector)].find((el) => el.textContent === text);
      const at = pane.getBoundingClientRect();
      const box = el?.getBoundingClientRect();
      return box ? { top: Math.round(box.top - at.top), middle: Math.round(box.top + box.height / 2 - at.top - pane.clientHeight / 2), scrolled: Math.round(pane.scrollTop) } : null;
    },
    [PANE, selector, text],
  );
await scrollPane(0);
await page.locator(`${PANE} .milkdown a`, { hasText: "to the end" }).click();
await arrived();
let landed = await under("h2", "The end");
step("a link to a heading past the long table lands with the heading at the top of the pane", !!landed && landed.scrolled > 10000 && near(landed.top, 0, 2), JSON.stringify(landed));
await page.locator(".doc-outline").hover();
await page.locator(".doc-outline-item", { hasText: "The start" }).click();
await arrived();
landed = await under("h2", "The start");
// (LAND in src/DocOutline.tsx: a heading gone to from the outline lands
// this far under the pane's top.)
const LAND = 24;
step("the outline goes back to the first heading", !!landed && landed.scrolled < 1000 && near(landed.top, LAND, 2), JSON.stringify(landed));
await page.locator(".doc-outline").hover();
await page.locator(".doc-outline-item", { hasText: "The end" }).click();
await arrived();
landed = await under("h2", "The end");
step("the outline goes to a heading past the long table, and it lands where the outline puts a heading", !!landed && landed.scrolled > 10000 && near(landed.top, LAND, 2), JSON.stringify(landed));
await scrollPane(0);
await page.locator(`${PANE} .milkdown h1`).click();
await page.keyboard.press(`${MOD}+f`);
await page.locator(".find-input").waitFor();
await page.keyboard.type("Name 452");
await arrived();
landed = await under(".dk-table td", "Name 452");
step("a find's match far down the long table is brought to the middle of the pane", !!landed && Math.abs(landed.middle) <= 40, JSON.stringify(landed));
await page.keyboard.press("Escape");
await poll(async () => (await page.locator(".find-bar").count()) === 0);

// The long table as a sheet with Wrap on, where its rows are as high as
// what they hold: the rows near what shows are kept drawn there too, and
// the place it is left at is kept by the row at the top of what scrolls
// (under the strip; under the header row where the table keeps that in
// view, which this one does not).
const BAR = PANE.replace(" .editor-wrap", "");
await scrollPane(0);
await page.locator(`${PANE} .dk-table tbody > tr`).nth(3).locator(":scope > :nth-child(2)").click();
await page.keyboard.press(`${MOD}+Alt+Enter`);
await poll(() => page.evaluate((PANE) => !!document.querySelector(`${PANE} .ProseMirror.dk-sheet-on`), PANE));
await page.locator(`${BAR} [data-tool="wrap"]`).click();
await settle(400);
const sheetTop = () =>
  page.evaluate((PANE) => {
    const pane = document.querySelector(PANE);
    const all = [...pane.querySelectorAll(".dk-sheet tbody > tr")];
    const edge = Math.max(pane.querySelector(".sheet-strip").getBoundingClientRect().bottom, all[0].getBoundingClientRect().bottom);
    const row = all.findIndex((tr, i) => i > 0 && tr.getBoundingClientRect().bottom > edge);
    return row < 0 ? null : { row, above: Math.round(edge - all[row].getBoundingClientRect().top) };
  }, PANE);
await scrollPane(await page.evaluate((PANE) => Math.round(document.querySelector(PANE).scrollHeight * 0.6), PANE));
await settle(400);
const sheetRows = await page.evaluate((PANE) => {
  const pane = document.querySelector(PANE);
  const at = pane.getBoundingClientRect();
  const all = [...pane.querySelectorAll(".dk-sheet tbody > tr")];
  const kept = (tr) => tr.classList.contains("dk-row-kept");
  // The header row apart: it is with the rows at the sheet's top.
  const seen = all.map((tr, i) => [tr.getBoundingClientRect(), i]).filter(([r, i]) => i > 0 && r.bottom > at.top && r.top < at.bottom).map(([, i]) => i);
  const [first, last] = [seen[0], seen[seen.length - 1]];
  return { first, last, seen: seen.every((i) => kept(all[i])), before: kept(all[first - 5]), after: kept(all[last + 5]), kept: all.filter(kept).length };
}, PANE);
step(
  "a sheet's rows are kept drawn near what its pane shows: the ones in view and some before and after, not all of them",
  sheetRows.first > 100 && sheetRows.seen && sheetRows.before && sheetRows.after && sheetRows.kept < LONG_ROWS / 3,
  JSON.stringify(sheetRows),
);
const sheetLeft = await sheetTop();
await page.locator(".tab .tab-main", { hasText: "other" }).click();
await poll(async () => (await page.locator(`${PANE} .milkdown .dk-table`).count()) === 0);
await settle(300);
await page.locator(".tab.is-sheet .tab-main").click();
await poll(() => page.evaluate((PANE) => !!document.querySelector(`${PANE} .ProseMirror.dk-sheet-on`), PANE));
await settle(1200);
const sheetBack = await sheetTop();
step(
  "a sheet with rows that wrap, left in the middle and come back to, is at the same rows",
  !!sheetLeft && !!sheetBack && sheetLeft.row > 100 && sheetBack.row === sheetLeft.row && near(sheetBack.above, sheetLeft.above),
  JSON.stringify([sheetLeft, sheetBack]),
);
// Back to the note from a cell far down: the cell is in the middle of the
// pane, though the note's rows above it were never drawn.
const cellAt = sheetBack ? sheetBack.row + 6 : 6;
await page.locator(`${PANE} .dk-sheet tbody > tr`).nth(cellAt).locator(":scope > :nth-child(2)").click();
await page.locator(`${BAR} .sheet-bar-note`).click();
await poll(() => page.evaluate((PANE) => !document.querySelector(`${PANE} .ProseMirror.dk-sheet-on`), PANE));
await settle(1200);
landed = await under(".dk-table td", `Name ${cellAt}`);
step("back in the note from a cell far down its sheet, that cell is in the middle of the pane", !!landed && Math.abs(landed.middle) <= 20, JSON.stringify([cellAt, landed]));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
