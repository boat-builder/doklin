// Drives *Linked from* in the REAL App, in Chromium (follow.html: the Mac's
// backend over an in-memory /docs workspace of linked notes, whose stub
// answers `cloud_linkers` from the texts as they stand):
//
//   - the notes that link to a document are listed at its end, by name, each
//     with its folder; a document nothing links to has no list;
//   - under a short note the list shows without a scroll;
//   - a row opens its note as a link does: in the tab, where Back returns,
//     or with ⌘ in a new tab beside;
//   - a long list shows its first rows, and the rest when asked;
//   - the list is read again when a sync is applied, when another note
//     saved here no longer links to the document, and when a row's note
//     turns out to be gone;
//   - under an html document the list is a line at the pane's foot that
//     opens when pressed, and the page ends where it begins.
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
const labels = async () => (await page.locator(".tab .tab-label").allTextContents()).join(",");
const key = (k) => page.keyboard.press(k);
const openInTree = (path) => page.locator(`[data-tree-path="${path}"]`).click();
const list = (side = "left") => pane(side).locator('[data-testid="linked-from"]');
const rows = (side = "left") => list(side).locator(".doc-linked-from-row");
const names = async (side = "left") => (await rows(side).locator(".name").allTextContents()).join(",");
const count = (side = "left") => list(side).locator(".doc-linked-from-count").textContent({ timeout: 500 });
const says = (n, side = "left") => poll(async () => (await count(side)) === n);
// The list was asked for, so one that is not there is not one still to come.
const asked = (path) => poll(() => page.evaluate((p) => window.__linkersAsked.includes(p), path));

/* 1 — at a note's end */
await at("A");
await poll(async () => (await list().count()) === 1);
await list().scrollIntoViewIfNeeded();
step("the notes that link to a note are listed at its end", (await count()) === "1 note" && (await names()) === "b", `${await count()}: ${await names()}`);

/* 2 — nothing links here */
await openInTree("/docs/e.md");
await at("E");
await asked("/docs/e.md");
await page.waitForTimeout(300);
step("a note nothing links to has no list", (await list().count()) === 0);

/* 3 — a short note */
await page.locator('[data-tree-path="/docs/sub"]').click();
await openInTree("/docs/sub/c.md");
await at("C");
await says("3 notes");
{
  const fits = await pane().locator(".editor-wrap").evaluate((el) => el.scrollHeight <= el.clientHeight);
  const box = await list().boundingBox();
  step(
    "under a short note the list shows without a scroll, its notes by name",
    fits && box.y + box.height <= 800 && (await names()) === "a,b,h",
    `${await names()}, fits ${fits}`,
  );
}

/* 4 — a row opens its note as a link does */
await rows().filter({ hasText: /^b$/ }).click();
step("a row opens its note in the tab", (await at("B")) && (await labels()).split(",").includes("b") && !(await labels()).split(",").includes("c"), await labels());
await key("Meta+BracketLeft");
step("…and Back returns to the document it was listed under", await at("C"));
await says("3 notes");
{
  const before = await labels();
  await rows().filter({ hasText: /^h$/ }).click({ modifiers: ["Meta"] });
  const beside = await poll(async () => (await labels()) === before.replace("c", "c,h"));
  step("with ⌘ it opens in a new tab beside, and nothing else moves", beside && (await heading()) === "C", `${before} → ${await labels()}`);
}

/* 5 — a long list */
await openInTree("/docs/f.md");
await at("F");
await says("13 notes");
{
  const first = await rows().count();
  const where = await rows().nth(1).locator(".where").textContent();
  const more = list().locator(".doc-linked-from-more");
  const offered = await more.textContent();
  await more.click();
  step(
    "a long list shows its first notes, each with its folder, and the rest when asked",
    first === 8 && where === "many" && offered === "Show all 13" && (await poll(async () => (await rows().count()) === 13)),
    `${first} rows, “${where}”, “${offered}”`,
  );
}

/* 6 — read again */
await page.evaluate(() => {
  window.__fs.delete("/docs/many/m12.md");
  window.__say("cloud-applied", { root: "/docs", paths: ["many/m12.md"] });
});
step("a sync that is applied reads the list again", await says("12 notes"));
await page.evaluate(() => window.__fs.delete("/docs/many/m11.md"));
await rows().filter({ hasText: /^m11/ }).click();
step("a row whose note is gone opens nothing, and the list is read again without it", (await says("11 notes")) && (await heading()) === "F");
{
  // d beside f, and d's link to f typed away: f's list is told by the save.
  const row = await page.locator('[data-tree-path="/docs/d.md"]').boundingBox();
  const area = await page.locator(".editor-area").boundingBox();
  await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.8, area.y + 240, { steps: 10 });
  await page.mouse.up();
  await at("D", "right");
  const had = (await names()).split(",").includes("d");
  await pane("right").locator(".ProseMirror p").first().click();
  await key("ControlOrMeta+A");
  await page.keyboard.type("Nothing leads on from here.");
  const told = await says("10 notes");
  step(
    "another note saved here without its link is off the list, with nothing asked of the reader",
    had && told && !(await names()).split(",").includes("d"),
    await names(),
  );
  await page.locator(".pane-header-close").last().click();
  await poll(async () => (await page.locator(".pane-header").count()) === 0);
}

/* 7 — under an html document */
await openInTree("/docs/web.html");
await poll(async () => (await page.locator(".html-preview").count()) === 1);
await poll(async () => (await list().count()) === 1);
{
  const head = list().locator(".doc-linked-from-head");
  const closed = (await rows().count()) === 0 && (await head.getAttribute("aria-expanded")) === "false";
  const bar = await list().boundingBox();
  const frame = await page.locator(".html-view").boundingBox();
  step(
    "under an html document the list is a line at the pane's foot, and the page ends where it begins",
    closed && (await count()) === "1 note" && Math.abs(frame.y + frame.height - bar.y) <= 1 && Math.abs(bar.y + bar.height - 800) <= 1,
    `frame ends ${frame.y + frame.height}, bar ${bar.y}–${bar.y + bar.height}`,
  );
  await head.click();
  const opened = await poll(async () => (await names()) === "h");
  const shorter = await poll(async () => (await page.locator(".html-view").boundingBox()).height < frame.height, 2000);
  step("pressed, it opens, and the page ends above it", opened && shorter);
  await rows().first().click();
  step("…and a row there opens its note in the tab", await at("H"));
}

step("no page errors", errors.length === 0, errors.join(" | "));

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed`);
await browser.close();
process.exit(failed ? 1 : 0);
