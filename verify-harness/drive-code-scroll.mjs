// Drives code blocks' horizontal scrollbar (src/codeScroll.ts): a code block
// is as tall as its code, plus room for a scrollbar only while a line is
// wider than the block. On load, with a line typed past a block's edge and
// taken back, and with the pane narrowed and widened again, every block, the
// editor around it and the block's host stay that tall: no empty strip under
// short code, no line cut off under a bar.
//
// The bug this guards was WebKit's (the Mac app, Safari): run it there with
// ENGINE=webkit (on a Mac). Chromium runs with its scrollbars shown, so the
// app's 10 px bars take room as they do on the Mac. Needs the repo-root vite
// dev server (port 1420, or PORT).
import { chromium, webkit } from "playwright";
import { existsSync } from "node:fs";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 15000, every = 100) {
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

const WEBKIT = process.env.ENGINE === "webkit";
const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROMIUM ?? (existsSync(RUNNER_CHROMIUM) ? RUNNER_CHROMIUM : undefined);
const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      args: ["--no-sandbox"],
      // Headless Chromium hides scrollbars; shown, they take room as the
      // app's own bars do.
      ignoreDefaultArgs: ["--hide-scrollbars"],
    });
const page = await browser.newPage({ viewport: { width: 1100, height: 1200 } });
page.on("pageerror", (e) => {
  console.log("PAGEERROR:", e.message);
  step("no page error", false, e.message);
});
const MOD = process.platform === "darwin" ? "Meta" : "Control";

await page.goto(`http://localhost:${process.env.PORT ?? 1420}/verify-harness/code-scroll.html`);
await poll(() => page.evaluate(() => window.__ready && window.__boxes().length === 4));

const ROOM = await page.evaluate(() => window.__barRoom());
step("a horizontal scrollbar takes room here, so a wrong height shows", ROOM > 0, `${ROOM}px`);

/** What is wrong with each block, if anything; [] when every block is right. */
const faults = (boxes) =>
  boxes.flatMap((b, i) => {
    const f = [];
    const near = (x, y) => Math.abs(x - y) <= 1;
    if (b.bar !== (b.wide ? ROOM : 0)) f.push(`#${i} bar ${b.bar}px, a line ${b.wide ? "is" : "isn't"} wider`);
    if (!near(b.scroller, b.code + b.bar)) f.push(`#${i} scroller ${b.scroller} for code ${b.code} and bar ${b.bar}`);
    if (b.inside + 1 < b.code) f.push(`#${i} code ${b.code} cut to ${b.inside}`);
    if (!near(b.editor, b.scroller) || !near(b.host, b.editor)) f.push(`#${i} editor ${b.editor}, host ${b.host}, scroller ${b.scroller}`);
    return f;
  });

/** Every block right, settled: the bar is decided in CodeMirror's next measure. */
async function settled(name, expectWide) {
  let seen = [];
  try {
    await poll(async () => {
      const boxes = await page.evaluate(() => window.__boxes());
      const wide = boxes.map((b) => b.wide);
      seen = [...faults(boxes), ...(expectWide.every((w, i) => w === wide[i]) ? [] : [`wide ${JSON.stringify(wide)}`])];
      return seen.length === 0;
    }, 4000);
    // Still right a moment later: nothing laid out afterwards undid it.
    await page.waitForTimeout(400);
    seen = faults(await page.evaluate(() => window.__boxes()));
    step(name, seen.length === 0, seen.join("; "));
  } catch {
    step(name, false, seen.join("; "));
  }
}

// Fonts arrive after the first layout; the boxes must hold through that too.
await page.evaluate(() => document.fonts.ready);
await settled("on load: short code has no bar and no room for one; the long line has its bar", [false, false, false, true]);

// A line typed past the first block's edge, at the end of its code: a press
// in the block right of the code (and left of its Copy button, which floats
// over the top right corner) puts the caret there.
const first = page.locator(".milkdown-code-block .cm-content").first();
const box = await first.boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await page.keyboard.insertText(` // ${"y".repeat(200)}`);
await settled("a line typed past the block's edge brings the bar and its room, cutting nothing off", [true, false, false, true]);

await page.keyboard.press(`${MOD}+z`);
await poll(() => page.evaluate(() => document.querySelector(".milkdown-code-block .cm-content").textContent === "let a = 1;"));
await settled("taken back, the bar goes and so does its room", [false, false, false, true]);

// The pane narrowed until the short lines no longer fit, then widened again.
await page.evaluate(() => (document.querySelector(".harness-editor-wrap").style.width = "280px"));
await settled("a narrow pane gives every line that no longer fits its bar", [false, true, true, true]);
await page.evaluate(() => (document.querySelector(".harness-editor-wrap").style.width = ""));
await settled("widened again, the short code loses its bars", [false, false, false, true]);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
