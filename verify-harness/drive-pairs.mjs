// Drives the REAL App over split.html's IPC stub (the Mac's backend) through
// a document following its pair while it is on screen: a page that comes
// beside the open note brings the MD/HTML switcher, which a note with no
// page does not have; one that goes takes the switcher with it and every
// pane on it back to the note (one pane, both halves of a split of the note,
// the other half of a split of two documents), and a note that comes beside
// an open page makes the page's tab the note's, still on the page. The watcher's word on each file is raised by hand
// (`__fileChanged`), as src-tauri's watcher emits it: a snapshot, or null
// once the file is gone.
//
// Needs a vite server on the worktree (see CLAUDE.md); HARNESS_ORIGIN
// overrides it (default http://localhost:1420).
import { chromium } from "playwright";

import { existsSync, mkdirSync } from "node:fs";
const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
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
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto(`${process.env.HARNESS_ORIGIN ?? "http://localhost:1420"}/verify-harness/split.html`);

const pageHtml = (title) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1></main></body></html>`;
const put = (path, text) =>
  page.evaluate(([p, t]) => {
    window.__fs.set(p, t);
    window.__fileChanged(p);
  }, [path, text]);
const drop = (path) =>
  page.evaluate((p) => {
    window.__fs.delete(p);
    window.__fileChanged(p);
  }, path);

// The bar's switcher (one pane), and a pane's own (a split): there only
// while the document has a page.
const barSeg = (label) => page.locator(".view-toggle .view-toggle-seg", { hasText: label });
const pane = (side) => page.locator(`.editor-pane[data-side="${side}"]`);
const seg = (side, label) => pane(side).locator(".pane-header .view-toggle-seg", { hasText: label });
const noSwitch = async (scope) => (await scope.locator(".view-toggle").count()) === 0;
const enabled = async (loc) => (await loc.count()) === 1 && !(await loc.isDisabled());
const active = (loc) => loc.evaluate((el) => el.classList.contains("is-active"));
const shownPage = (scope) => scope.locator("iframe.html-preview");
const pageSays = (scope, words) =>
  scope
    .locator("iframe.html-preview")
    .first()
    .contentFrame()
    .locator("h1")
    .textContent()
    .then((t) => t?.includes(words) ?? false);
const noteSays = (scope, words) =>
  scope
    .locator(".ProseMirror")
    .first()
    .textContent()
    .then((t) => t?.includes(words) ?? false);

/* 1 — a note with no page: no switcher */
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Notes"));
await page.locator(".tab-main", { hasText: "other" }).click();
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Other"));
step("a note with no page has no MD/HTML switcher", await noSwitch(page));
step(
  "the backend watches the page the note does not have yet",
  await poll(async () => (await page.evaluate(() => window.__watched ?? [])).includes("/docs/other.html")),
  JSON.stringify(await page.evaluate(() => window.__watched)),
);

/* 2 — a page comes beside the open note */
await put("/docs/other.html", pageHtml("Other page"));
step("a page that comes beside the open note brings the switcher, its HTML side on", await poll(() => enabled(barSeg("HTML"))));
step("…and the note stays on screen", (await active(barSeg("MD"))) && (await noteSays(page, "Other")));
await barSeg("HTML").click();
step("the page it got shows", await poll(() => pageSays(page, "Other page")));

/* 3 — the page is written again, then goes */
await put("/docs/other.html", pageHtml("Other page, again"));
step("a page written again shows anew", await poll(() => pageSays(page, "Other page, again")));
await drop("/docs/other.html");
step(
  "a page that goes takes the view back to the note, and the switcher with it",
  await poll(async () => (await shownPage(page).count()) === 0 && (await noSwitch(page)) && (await noteSays(page, "Other"))),
);
await page.screenshot({ path: SHOTS + "pairs-page-gone.png" });

/* 4 — a note comes beside an open page */
await page.evaluate(() => window.__fs.set("/docs/page.html", "<!doctype html><html><body><main><h1>Just a page</h1></main></body></html>"));
await page.evaluate(() => window.__emit("cloud-applied", { root: "/docs", paths: ["page.html"] }));
await poll(async () => (await page.locator('[data-tree-path="/docs/page.html"]').count()) === 1);
await page.locator('[data-tree-path="/docs/page.html"]').click();
step(
  "a page alone opens on itself, its MD side off",
  await poll(async () => (await pageSays(page, "Just a page")) && !(await enabled(barSeg("MD")))),
);
const tabsBefore = await page.locator(".tab").count();
await put("/docs/page.md", "# A note for the page\n\nIt came after the page.\n");
step(
  "a note that comes beside the open page turns the MD side on, the page still shown",
  await poll(async () => (await enabled(barSeg("MD"))) && (await active(barSeg("HTML"))) && (await pageSays(page, "Just a page"))),
);
step(
  "…in the same tab, which is the note's now",
  (await page.locator(".tab").count()) === tabsBefore &&
    (await page.evaluate(() => JSON.parse(localStorage.getItem("doklin:session") ?? "{}")?.sessions?.["/docs"]?.tabs?.some((t) => t.path === "/docs/page.md"))),
);
await barSeg("MD").click();
step("the note is a click away", await poll(() => noteSays(page, "A note for the page")));

/* 5 — a split of the note, md | page: the page goes, then comes back */
await page.locator(".tab-main", { hasText: "notes" }).click();
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Notes"));
await page.locator(".split-toggle").click();
await poll(async () => (await page.locator(".pane-header").count()) === 2);
await seg("right", "HTML").click();
await poll(async () => (await shownPage(pane("right")).count()) === 1);
await drop("/docs/notes.html");
step(
  "split of the note: the page going leaves both panes on the note, with no switcher",
  await poll(
    async () =>
      (await shownPage(pane("right")).count()) === 0 &&
      (await noSwitch(pane("right"))) &&
      (await noSwitch(pane("left"))) &&
      (await noteSays(pane("right"), "Notes")),
  ),
);
await put("/docs/notes.html", pageHtml("Notes page"));
step(
  "…and coming back brings the switcher to both panes, HTML on",
  await poll(async () => (await enabled(seg("right", "HTML"))) && (await enabled(seg("left", "HTML")))),
);

/* 6 — a split of two documents: the other pane's page goes */
await seg("right", "HTML").click();
await poll(() => pageSays(pane("right"), "Notes page"));
await page.locator(".tab-main", { hasText: "other" }).click();
await poll(async () => (await noteSays(pane("left"), "Other")) && (await pageSays(pane("right"), "Notes page")));
await drop("/docs/notes.html");
step(
  "the other document's page going takes its pane back to its note",
  await poll(
    async () =>
      (await noSwitch(pane("right"))) &&
      (await shownPage(pane("right")).count()) === 0 &&
      (await noteSays(pane("right"), "Notes")),
  ),
);
await put("/docs/notes.html", pageHtml("Notes page"));
step("…and its coming back brings that pane's switcher, HTML on", await poll(() => enabled(seg("right", "HTML"))));
await page.screenshot({ path: SHOTS + "pairs-split.png" });

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
