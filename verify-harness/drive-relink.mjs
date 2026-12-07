// Drives what a rename asks of the engine, in the REAL App, in Chromium
// (follow.html: the Mac's backend over an in-memory /docs workspace, whose
// stub keeps each `cloud_links_moved` asked and answers what the drive says):
//
//   - renaming a note asks the engine to write the links around it, once,
//     with the folder and what moved;
//   - a note on screen that the engine wrote is read again, with nothing to
//     reconcile;
//   - a note's html version goes with it, and is a move of its own;
//   - notes that could not be written are said, once, in a sentence.
//
// What the engine writes, and where, is its own test (engine/src/links/moved.rs).
//
// Needs a vite server on the worktree (see CLAUDE.md); HARNESS_ORIGIN
// overrides it (default http://localhost:1420).
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const ORIGIN = process.env.HARNESS_ORIGIN ?? "http://localhost:1420";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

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
  return false;
}

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.log("PAGEERROR:", e.message);
});

await page.goto(`${ORIGIN}/verify-harness/follow.html`);

const pane = (side = "left") => page.locator(`.editor-pane[data-side="${side}"]`);
const heading = async (side = "left") =>
  (await pane(side).locator(".ProseMirror h1").first().textContent({ timeout: 500 }))?.trim();
const at = (title, side = "left") => poll(async () => (await heading(side)) === title);
const link = (text, side = "left") => pane(side).locator(".ProseMirror a", { hasText: text });
const title = (side) => pane(side).locator(".doc-title textarea");
const asked = () => page.evaluate(() => window.__relinked);
const files = () => page.evaluate(() => [...window.__fs.keys()]);
// Type a note's new name above it, and leave the title.
const rename = async (side, name) => {
  await title(side).click();
  await title(side).selectText();
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
};

/* 1 — a rename asks, with the folder and what moved */
await at("A");
{
  // g beside a, which links to it.
  const row = await page.locator('[data-tree-path="/docs/g.md"]').boundingBox();
  const area = await page.locator(".editor-area").boundingBox();
  await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.8, area.y + 240, { steps: 10 });
  await page.mouse.up();
  await at("G", "right");
}
// The engine, as the drive plays it: a's link written from where g is now.
await page.evaluate(() => {
  window.__relink = () => {
    const a = window.__fs.get("/docs/a.md");
    window.__fs.set("/docs/a.md", a.replace("[to g](./g.md)", "[to the goal](./goal.md)"));
    return { written: ["a.md"], failed: [] };
  };
});
await rename("right", "goal");
{
  const once = await poll(async () => (await asked()).length === 1);
  const ask = (await asked())[0];
  step(
    "renaming a note asks the engine to write the links around it, with the folder and what moved",
    once && JSON.stringify(ask) === JSON.stringify({ root: "/docs", moves: [{ from: "/docs/g.md", to: "/docs/goal.md" }] }),
    JSON.stringify(ask),
  );
}

/* 2 — what is on screen is read again */
{
  const read = await poll(async () => (await link("to the goal").count()) === 1);
  const quiet = (await page.locator(".conflict-banner").count()) === 0;
  const kept = await page.evaluate(() => window.__writes.includes("/docs/a.md"));
  step(
    "a note on screen that the engine wrote is read again, with nothing to reconcile and nothing written over it",
    read && quiet && !kept && (await heading("left")) === "A",
    `read ${read}, quiet ${quiet}, written by the app ${kept}`,
  );
  await page.locator(".pane-header-close").last().click();
  await poll(async () => (await page.locator(".pane-header").count()) === 0);
}

/* 3 — a note's html version is a move of its own */
await page.evaluate(() => {
  window.__relinked.length = 0;
  window.__relink = null;
});
await page.locator('[data-tree-path="/docs/pair.md"]').click();
await at("Pair");
await rename("left", "duo");
{
  const once = await poll(async () => (await asked()).length === 1);
  const ask = (await asked())[0];
  const want = {
    root: "/docs",
    moves: [
      { from: "/docs/pair.md", to: "/docs/duo.md" },
      { from: "/docs/pair.html", to: "/docs/duo.html" },
    ],
  };
  const there = await files();
  step(
    "a note's html version goes with it, and the engine is told it moved too",
    once && JSON.stringify(ask) === JSON.stringify(want) && there.includes("/docs/duo.html") && !there.includes("/docs/pair.html"),
    JSON.stringify(ask),
  );
}

/* 4 — what could not be written is said */
await page.evaluate(() => {
  window.__relinked.length = 0;
  window.__relink = () => ({ written: [], failed: ["b.md", "sub/c.md"] });
});
await rename("left", "trio");
{
  const toast = page.locator(".toast.is-warn .toast-text");
  const said = await poll(async () => (await toast.count()) === 1);
  const text = said ? await toast.textContent() : "";
  step(
    "notes that could not be written are said once, in a sentence",
    said && text.startsWith("Couldn't write the links in 2 notes to where “trio.md” is now.") && (await asked()).length === 1,
    text,
  );
}

step("no page errors", errors.length === 0, errors.join(" | "));

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed`);
await browser.close();
process.exit(failed ? 1 : 0);
