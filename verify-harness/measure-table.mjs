// Measures a note with one big table in the REAL App (split.html, as the
// drivers use it): how long each act holds the page until it is drawn
// again (open, leave, come back, a click, a letter, an arrow, a jump), how
// long the frames are while it scrolls, and whether what is in view keeps
// its place when it is scrolled up from the end. Prints one line. It
// checks nothing: run it on two checkouts, each with its own vite server,
// and compare.
//   node verify-harness/measure-table.mjs [ROWS] [COLS]     default 1000 12
// PORT is the vite server's (default 1420); ENGINE=webkit measures in the
// engine the apps have. Numbers from a Linux WebKit say little about a
// Mac's: measure there. SHEET=1 measures the table open as a sheet instead
// (to the sheet and back, a click, an arrow, a letter, a jump, the frames
// of a slow and of a fast scroll). CSS='a rule' adds that rule to the page
// first: what a rule costs is the difference between two runs.
import { chromium, webkit } from "playwright";
import { existsSync } from "node:fs";

const [ROWS = "1000", COLS = "12"] = process.argv.slice(2);
const PORT = process.env.PORT ?? "1420";
const ENGINE = process.env.ENGINE === "webkit" ? "webkit" : "chromium";
const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROMIUM ?? (existsSync(RUNNER_CHROMIUM) ? RUNNER_CHROMIUM : undefined);
const browser = ENGINE === "webkit" ? await webkit.launch() : await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => Math.round([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]);
const long = "Waiting on legal for the refund line, and then on the design review that Maya asked for last week before it can ship";
const cols = Number(COLS),
  rows = Number(ROWS);
let NOTE =
  "# Long\n\nBefore.\n\n| " + Array.from({ length: cols }, (_, c) => `Col ${c + 1}`).join(" | ") + " |\n| " + Array.from({ length: cols }, () => "---").join(" | ") + " |\n";
for (let i = 0; i < rows; i++) NOTE += "| " + Array.from({ length: cols }, (_, c) => (c === 1 && i % 3 === 0 ? long : `r${i}c${c}`)).join(" | ") + " |\n";
NOTE += "\nAfter.\n";
await page.goto(`http://localhost:${PORT}/verify-harness/split.html`);
await page.waitForSelector(".milkdown .ProseMirror");
await page.evaluate((note) => window.__fs.set("/docs/third.md", note), NOTE);
await sleep(500);
await page.evaluate(() => {
  window.__drawn = () =>
    new Promise((done) =>
      requestAnimationFrame(() => {
        const c = new MessageChannel();
        c.port1.onmessage = () => done(performance.now());
        c.port2.postMessage(0);
      }),
    );
  window.__held = [];
  const hold = (e) => {
    const t = performance.now();
    window.__drawn().then((now) => window.__held.push({ type: e.type, ms: now - t }));
  };
  addEventListener("keydown", hold, true);
  addEventListener("mousedown", hold, true);
});
const held = async (type) => {
  await sleep(300);
  const all = await page.evaluate(() => {
    const h = window.__held;
    window.__held = [];
    return h;
  });
  return all.filter((h) => h.type === type).map((h) => h.ms);
};
const open = async (path, ready) =>
  page.evaluate(
    async ([path, ready]) => {
      const t = performance.now();
      document.querySelector(`[data-tree-path="${path}"]`).click();
      for (;;) {
        await window.__drawn();
        if (document.querySelectorAll(ready).length >= 1) break;
      }
      await window.__drawn();
      return performance.now() - t;
    },
    [path, ready],
  );
const out = [];
const READY = ".milkdown table tbody tr:nth-child(5)";
out.push(`open ${Math.round(await open("/docs/third.md", READY))}`);
await sleep(1000);
if (process.env.CSS) await page.addStyleTag({ content: process.env.CSS });
const wrap = ".editor-pane .editor-wrap";
const at = (r, c) => page.locator(`.milkdown table tbody tr:nth-child(${r}) > :nth-child(${c})`);
const jump = (end) =>
  page.evaluate(
    async ([w, end]) => {
      const el = document.querySelector(w);
      const t = performance.now();
      el.scrollTo(0, end ? el.scrollHeight : 0);
      await window.__drawn();
      return Math.round(performance.now() - t);
    },
    [wrap, end],
  );
// Scrolled down every frame, by `step` px or (0) by what the pane shows:
// how long the frames are.
const frames = (step, count) =>
  page.evaluate(
    async ([w, step, count]) => {
      const el = document.querySelector(w);
      const by = step || el.clientHeight;
      const gaps = [];
      let last = performance.now();
      for (let i = 0; i < count; i++) {
        el.scrollTop += by;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        gaps.push(now - last);
        last = now;
      }
      gaps.sort((a, b) => a - b);
      return `median ${Math.round(gaps[count >> 1])}, worst ${Math.round(gaps[count - 1])}, over 34 ms ${gaps.filter((g) => g > 34).length} of ${count}`;
    },
    [wrap, step, count],
  );
if (process.env.SHEET) {
  const MOD = process.platform === "darwin" ? "Meta" : "Control";
  // How long a key holds the page until the sheet (or the note again) is drawn twice.
  const turn = (sheet) =>
    page.evaluate(async (sheet) => {
      const t = performance.now();
      for (;;) {
        await window.__drawn();
        if (!!document.querySelector(".milkdown .dk-sheet") === sheet) break;
      }
      await window.__drawn();
      return Math.round(performance.now() - t);
    }, sheet);
  await at(3, 2).click();
  await sleep(400);
  let turned = turn(true);
  await page.keyboard.press(`${MOD}+Alt+Enter`);
  out.push(`to the sheet ${await turned}`);
  await sleep(1000);
  await held("mousedown");
  const clicks = [];
  for (const r of [8, 10, 12, 9, 7, 11]) {
    await at(r, 4).click();
    clicks.push(...(await held("mousedown")));
  }
  out.push(`click ${median(clicks)}`);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("ArrowDown");
    await sleep(120);
  }
  out.push(`arrow ${median(await held("keydown"))}`);
  await page.keyboard.press("Enter");
  await sleep(300);
  await held("keydown");
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("x");
    await sleep(150);
  }
  const keys = await held("keydown");
  out.push(`letter ${median(keys)} (worst ${Math.round(Math.max(...keys))})`);
  await page.keyboard.press("Escape");
  await sleep(300);
  out.push(`to the end ${await jump(true)}`);
  await sleep(500);
  out.push(`to the top ${await jump(false)}`);
  await sleep(500);
  out.push(`frames while scrolling: ${await frames(90, 180)}`);
  await sleep(500);
  await jump(false);
  await sleep(500);
  out.push(`frames, a pane each: ${await frames(0, 25)}`);
  await sleep(500);
  out.push(`rows kept drawn ${await page.evaluate(() => document.querySelectorAll(".dk-row-kept").length)}`);
  await jump(false);
  await sleep(500);
  await at(3, 2).click();
  await sleep(400);
  turned = turn(false);
  await page.keyboard.press(`${MOD}+Alt+Enter`);
  out.push(`to the note ${await turned}`);
  console.log(`${ENGINE} ${PORT} ${rows}x${cols} sheet: ${out.join("; ")}`);
  await browser.close();
  process.exit(0);
}
const others = await page.evaluate(() =>
  [...document.querySelectorAll("[data-tree-path]")].map((e) => e.getAttribute("data-tree-path")).filter((p) => p.endsWith(".md") && p !== "/docs/third.md"),
);
const away = await open(others[0], ".milkdown .ProseMirror");
await sleep(800);
out.push(`leave ${Math.round(away)}, back ${Math.round(await open("/docs/third.md", READY))}`);
await sleep(1000);
await at(6, 3).click();
await sleep(400);
await held("mousedown");
const clicks = [];
for (const r of [8, 10, 12, 9, 7, 11]) {
  await at(r, 1).click();
  clicks.push(...(await held("mousedown")));
}
out.push(`click ${median(clicks)}`);
const type = async (n) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press("x");
    await sleep(130);
  }
  return held("keydown");
};
// A letter in a cell already as wide as a column gets: no width changes.
await at(5, 2).click();
await sleep(300);
await held("mousedown");
let keys = await type(12);
out.push(`letter, widths as they were ${median(keys)} (worst ${Math.round(Math.max(...keys))})`);
// Letters that each widen their column: the cell is first made the widest of its column.
await at(7, cols >= 3 ? 3 : 1).click();
await sleep(300);
for (let i = 0; i < 14; i++) await page.keyboard.press("x");
await sleep(500);
await held("keydown");
keys = await type(12);
out.push(`letter that widens its column ${median(keys)} (worst ${Math.round(Math.max(...keys))})`);
for (let i = 0; i < 10; i++) {
  await page.keyboard.press("ArrowDown");
  await sleep(120);
}
out.push(`arrow ${median(await held("keydown"))}`);
out.push(`to the end ${await jump(true)}`);
await sleep(500);
out.push(`to the top ${await jump(false)}`);
await sleep(500);
// Scrolled down a little every frame for three seconds, then by what the
// pane shows every frame (from the top again: rows not yet drawn).
out.push(`frames while scrolling: ${await frames(90, 180)}`);
await sleep(500);
await jump(false);
await sleep(500);
await page.evaluate((w) => document.querySelector(w).scrollTo(0, 20000), wrap);
await sleep(500);
out.push(`frames, a pane each: ${await frames(0, 25)}`);
await sleep(500);
// Up from the end in steps with no animation: does the row in the middle move by the step?
for (const STEP of [150, 30]) {
  await page.evaluate((w) => {
    const el = document.querySelector(w);
    el.scrollTo(0, el.scrollHeight);
  }, wrap);
  await sleep(500);
  const res = await page.evaluate(
    async ([w, STEP]) => {
      const el = document.querySelector(w);
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const pane = el.getBoundingClientRect();
      let off = 0,
        worst = 0,
        steps = 0;
      for (let i = 0; i < 80 && el.scrollTop > 2000; i++) {
        const tr = document.elementFromPoint(pane.left + 300, pane.top + pane.height / 2)?.closest("tr");
        if (!tr) {
          await frame();
          continue;
        }
        const top = tr.getBoundingClientRect().top;
        el.scrollTop -= STEP;
        await frame();
        await frame();
        const moved = Math.round(tr.getBoundingClientRect().top - top);
        steps++;
        if (Math.abs(moved - STEP) > 2) {
          off++;
          worst = Math.max(worst, Math.abs(moved - STEP));
        }
      }
      return `${off} of ${steps} slipped` + (off ? ` (worst ${worst} px)` : "");
    },
    [wrap, STEP],
  );
  out.push(`steps of ${STEP} up: ${res}`);
}
// The same with the wheel.
await page.evaluate((w) => {
  const el = document.querySelector(w);
  el.scrollTo(0, el.scrollHeight);
}, wrap);
await sleep(500);
await page.mouse.move(700, 500);
let off = 0,
  worst = 0,
  steps = 0;
for (let i = 0; i < 60; i++) {
  const before = await page.evaluate((w) => {
    const pane = document.querySelector(w).getBoundingClientRect();
    const tr = document.elementFromPoint(pane.left + 300, pane.top + pane.height / 2)?.closest("tr");
    return tr ? { row: [...tr.parentElement.children].indexOf(tr), top: Math.round(tr.getBoundingClientRect().top) } : null;
  }, wrap);
  await page.mouse.wheel(0, -100);
  await sleep(80);
  if (!before) continue;
  const after = await page.evaluate(([w, row]) => Math.round(document.querySelectorAll(w + " .dk-table tbody tr")[row].getBoundingClientRect().top), [wrap, before.row]);
  steps++;
  if (Math.abs(after - before.top - 100) > 3) {
    off++;
    worst = Math.max(worst, Math.abs(after - before.top - 100));
  }
}
out.push(`wheel up: ${off} of ${steps} slipped` + (off ? ` (worst ${worst} px)` : ""));
out.push(`rows kept drawn ${await page.evaluate(() => document.querySelectorAll(".dk-row-kept").length)}`);
console.log(`${ENGINE} ${PORT} ${rows}x${cols}: ${out.join("; ")}`);
await browser.close();
