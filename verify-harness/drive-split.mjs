// Drives the REAL App's split view in Chromium (split.html boots <App/> over
// an in-memory IPC stub with a /docs workspace): VS Code-style same-document
// splits (a live editor and a read-only mirror that tracks autosaves),
// two-document splits with promotion, sync scroll OFF by default (opt-in
// chain), divider and
// sidebar resizing, and drag-to-pane from both the tab bar and the file
// tree.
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
  throw new Error("poll timeout: " + last);
}

const settle = (ms = 350) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto(`${process.env.HARNESS_ORIGIN ?? "http://localhost:1420"}/verify-harness/split.html`);

const pane = (side) => page.locator(`.editor-pane[data-side="${side}"]`);
const header = (side) => pane(side).locator(".pane-header");
const paneEditable = (side) =>
  pane(side)
    .locator(".ProseMirror")
    .evaluate((el) => el.getAttribute("contenteditable") === "true");
const headerFocused = (side) =>
  header(side).evaluate((el) => el.classList.contains("is-focused"));
const setWrapScroll = (side, top) =>
  pane(side)
    .locator(".editor-wrap")
    .evaluate((el, t) => {
      el.scrollTop = t;
    }, top);
const wrapScroll = (side) =>
  pane(side).locator(".editor-wrap").evaluate((el) => el.scrollTop);

/* 1 — boot: single pane, sidebar tree, notes.md */
await poll(async () => (await page.locator(".milkdown .ProseMirror").count()) === 1);
await poll(async () =>
  (await page.locator(".ProseMirror h1").first().textContent())?.includes("Notes"),
);
await poll(async () => (await page.locator('[data-tree-path="/docs/third.md"]').count()) === 1);
step(
  "boots: single pane, /docs sidebar listed, notes.md in the editor",
  (await page.locator(".pane-header").count()) === 0,
);

/* 2 — the split button opens the SAME doc twice: live and its mirror */
await page.locator(".split-toggle").click();
await poll(async () => (await page.locator(".pane-header").count()) === 2);
const bothTitledNotes =
  (await header("left").locator(".pane-header-title").textContent())?.includes("notes") &&
  (await header("right").locator(".pane-header-title").textContent())?.includes("notes");
const rightIsMirror = !(await paneEditable("right"));
step(
  "split opens the SAME doc twice: left live, right a read-only mirror, no second format to pick",
  bothTitledNotes && rightIsMirror && (await paneEditable("left")) && (await page.locator(".view-toggle-seg").count()) === 0,
);
await page.screenshot({ path: SHOTS + "split-mirror.png" });

/* 3 — the mirror tracks the live editor through autosaves */
await pane("left").locator(".ProseMirror h1").first().click();
await page.keyboard.press("End");
await page.keyboard.type(" MIRRORTEST");
await poll(
  async () =>
    (await pane("right").locator(".ProseMirror h1").first().textContent())?.includes(
      "MIRRORTEST",
    ),
  8000,
);
step("mirror pane refreshes from the autosave", true);

/* 4 — sync scroll is OFF by default */
const chainOff = !(await page
  .locator(".sync-scroll-toggle")
  .evaluate((el) => el.classList.contains("is-on")));
step("sync scroll defaults to OFF (independent panes)", chainOff);

/* 5 — with sync off, scrolling one pane leaves the other alone */
await pane("left").locator(".editor-wrap").hover();
await setWrapScroll("left", 800);
await settle(500);
step("sync off: the mirror stays put while the live pane scrolls", (await wrapScroll("right")) === 0);

/* 6 — chain on: panes scroll together */
await page.locator(".sync-scroll-toggle").click();
await pane("left").locator(".editor-wrap").hover();
await setWrapScroll("left", 1400);
await poll(async () => (await wrapScroll("right")) > 100);
step("sync on: the live pane drives the mirror", true, `mirror at ${await wrapScroll("right")}`);
await setWrapScroll("left", 0);
await poll(async () => (await wrapScroll("right")) < 50);

/* 7 — clicking another tab replaces the FOCUSED pane; the other stays */
await page.locator(".tab-main", { hasText: "other" }).click();
await poll(async () =>
  (await pane("left").locator(".ProseMirror h1").first().textContent())?.includes("Other"),
);
step(
  "tab click swaps the focused pane; the other pane keeps its document",
  (await header("right").locator(".pane-header-title").textContent())?.includes("notes"),
);

/* 8 — clicking inside the other pane promotes it, and it is the one edited */
await pane("right").locator(".ProseMirror h1").first().click();
await poll(async () => headerFocused("right"));
await poll(async () => paneEditable("right"));
step(
  "a click inside a pane promotes it",
  await page
    .locator(".tab", { hasText: "notes" })
    .evaluate((el) => el.classList.contains("is-active")),
);
await page.keyboard.press("End");
await page.keyboard.type(" SWAPPED");
await poll(
  async () => page.evaluate(() => window.__fs.get("/docs/notes.md").includes("SWAPPED")),
  8000,
);
step("the promoted pane autosaves to its own file", true);

/* 9 — sync across two documents */
await pane("left").locator(".editor-wrap").hover();
await setWrapScroll("left", 900);
await poll(async () => (await wrapScroll("right")) > 100);
step("sync scroll across two documents", true, `right at ${await wrapScroll("right")}`);
await page.screenshot({ path: SHOTS + "split-two-doc.png" });

/* 10 — divider drag resizes the split */
{
  const before = (await pane("left").boundingBox()).width;
  const div = await page.locator(".split-divider").boundingBox();
  await page.mouse.move(div.x + div.width / 2, div.y + 300);
  await page.mouse.down();
  await page.mouse.move(div.x + div.width / 2 + 120, div.y + 300, { steps: 6 });
  await page.mouse.up();
  const after = (await pane("left").boundingBox()).width;
  step("divider drag resizes the split", after - before > 80, `${before} → ${after}`);
}

/* 11 — dragging a file from the SIDEBAR into a pane opens it there */
{
  const row = await page.locator('[data-tree-path="/docs/third.md"]').boundingBox();
  const area = await page.locator(".editor-area").boundingBox();
  await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  await page.mouse.down();
  // Onto the pane that is not focused: the notes pane on the right is.
  await page.mouse.move(area.x + area.width * 0.2, area.y + 240, { steps: 10 });
  const overlayShown = await page.locator(".split-drop-half.is-left.is-active").isVisible();
  await page.mouse.up();
  await poll(async () =>
    (await header("left").locator(".pane-header-title").textContent())?.includes("third"),
  );
  const activeStillNotes = await page
    .locator(".tab", { hasText: "notes" })
    .evaluate((el) => el.classList.contains("is-active"));
  step(
    "sidebar file dragged onto a half opens THERE (tab added, focus untouched)",
    overlayShown && activeStillNotes && (await page.locator(".tab").count()) === 3,
  );
}
await page.screenshot({ path: SHOTS + "split-tree-drop.png" });

/* 12 — the sidebar's edge is draggable too */
{
  const before = (await page.locator(".sidebar").boundingBox()).width;
  const handle = await page.locator(".sidebar-resize").boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 300);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 90, handle.y + 300, { steps: 6 });
  await page.mouse.up();
  const after = (await page.locator(".sidebar").boundingBox()).width;
  step("sidebar width drags like the split divider", after - before > 60, `${before} → ${after}`);
}

/* 13 — closing a pane unsplits; every tab stays */
await header("right").locator(".pane-header-close").click();
await poll(async () => (await page.locator(".pane-header").count()) === 0);
step("closing a pane unsplits (tabs all remain)", (await page.locator(".tab").count()) === 3);

/* 14 — ⌘⇧\ same-doc split + session-restore round trip */
await page.keyboard.press("Meta+Shift+Backslash");
await poll(async () => (await page.locator(".pane-header").count()) === 2);
const dupTitles =
  (await header("left").locator(".pane-header-title").textContent()) ===
  (await header("right").locator(".pane-header-title").textContent());
await page.reload();
await poll(async () => (await page.locator(".pane-header").count()) === 2, 8000);
step(
  "⌘⇧\\ duplicates the active doc; reload restores the split from the session",
  dupTitles && (await page.locator(".editor-pane").count()) === 2,
);

/* 15 — following a link between notes (rides this harness because it is the
   one that boots the REAL app on a workspace; the click gesture itself is
   drive-links.mjs) */
await header("right").locator(".pane-header-close").click();
await poll(async () => (await page.locator(".pane-header").count()) === 0);
await page.locator('[data-tree-path="/docs/linked.md"]').click();
await poll(async () =>
  (await page.locator(".ProseMirror h1").first().textContent())?.includes("Linked"),
);
const activeTabLabel = () => page.locator(".tab.is-active .tab-label").textContent();
const tabCount = () => page.locator(".tab").count();

await page.locator(".milkdown .ProseMirror a", { hasText: "the other note" }).click();
await poll(async () => (await activeTabLabel())?.includes("other"));
step(
  "a link to a note next door opens that note (Notion's internal link)",
  (await activeTabLabel())?.includes("other"),
  await activeTabLabel(),
);

await page.locator(".tab", { hasText: "linked" }).click();
await poll(async () => (await activeTabLabel())?.includes("linked"));
const beforeMissing = await tabCount();
await page.locator(".milkdown .ProseMirror a", { hasText: "a missing one" }).click();
await page.waitForTimeout(300);
step(
  "a link to a file that isn't there does nothing (no empty tab)",
  (await tabCount()) === beforeMissing && (await activeTabLabel())?.includes("linked"),
);

await page.locator(".milkdown .ProseMirror a", { hasText: "the web" }).click();
await poll(async () =>
  page.evaluate(() => (window.__opened ?? []).includes("https://example.com/")),
);
step(
  "an external link goes to the system browser, not into a tab",
  (await tabCount()) === beforeMissing && (await activeTabLabel())?.includes("linked"),
);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed`);
await browser.close();
process.exit(failed ? 1 : 0);
