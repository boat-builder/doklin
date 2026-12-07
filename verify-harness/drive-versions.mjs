// Drives the version history rail in Chromium (cloud.html boots the REAL
// <App/> over an IPC stub whose versions_* commands answer from a scripted
// store, and whose restore actually writes the file and emits
// `versions-applied`). What this proves: history is not a cloud feature, a
// version is read where the document is, and a restore is undoable.
//
// The walk: the rail from the sidebar with NO cloud connected, its day
// groups and the ladder collapsed under an older day, the trust line, the
// in-place read-only preview and the live editor surviving it, Esc, Show
// changes, Restore + the toast's Undo, Make a copy, Name this version, the
// tab menu and ⌘⌥H, an untitled note having none, and a revision only the cloud has.
// Then the whole folder: the timeline, a partial restore, *Restore all*, the
// deleted row and its column — and the settings the two horizons, the space
// each store uses, the export and *Forget* live in.
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
// `PORT` picks the vite server (default 1420).
const PORT = process.env.PORT ?? "1420";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 6000, every = 60) {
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
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html`);

const tid = (name) => page.locator(`[data-testid="${name}"]`);
const versionCalls = (cmd) =>
  page.evaluate((c) => window.__versions.calls.filter((k) => k.cmd === c), cmd);
const lastVersionCall = async (cmd) => (await versionCalls(cmd)).at(-1);
const openRail = async (path) => {
  await page.locator(`[data-tree-path="${path}"]`).click({ button: "right" });
  await poll(async () => (await page.locator(".sidebar-menu-item", { hasText: "Version history" }).count()) === 1);
  await page.locator(".sidebar-menu-item", { hasText: "Version history" }).click();
  await poll(async () => (await tid("history-rail").count()) === 1);
};

await poll(async () => (await page.locator(".sidebar").count()) === 1);
await poll(async () => (await page.locator('[data-tree-path="/docs/other.md"]').count()) === 1);

/* 1 — the entry point exists with nothing connected: history is every
      workspace's, cloud or not. */
await page.locator('[data-tree-path="/docs/other.md"]').click({ button: "right" });
await poll(async () => (await page.locator(".sidebar-menu-item").count()) > 0);
const menuItems = await page.locator(".sidebar-menu-item").allTextContents();
step(
  "Version history… is offered with no cloud connected",
  menuItems.some((t) => t.includes("Version history")) &&
    (await page.evaluate(() => window.__cloud.statuses.length)) === 0,
);
await page.locator(".sidebar-menu-item", { hasText: "Version history" }).click();
await poll(async () => (await tid("history-rail").count()) === 1);

/* 2 — opening history opens the document too: a version shows where the
      document is, so the document has to be the one standing there. */
step(
  "the rail opens the document it lists",
  (await lastVersionCall("versions_history")).args.path === "/docs/other.md" &&
    (await page.locator(".tab.is-active .tab-label").textContent()) === "other",
);

/* 3 — the ladder, visible in the list: today and yesterday open, an older
      day collapsed to one row until it is asked to expand. */
await poll(async () => (await tid("history-day").count()) === 3);
const dayLabels = await page.locator(".history-day-label").allTextContents();
const openRows = await tid("history-version").count();
await tid("history-day").last().click();
await poll(async () => (await tid("history-version").count()) === openRows + 1);
step(
  "day groups: Today, Yesterday, then one row per older day that expands",
  dayLabels[0] === "Today" && dayLabels[1] === "Yesterday" && dayLabels.length === 3 && openRows === 3,
  dayLabels.join(" | "),
);

/* 4 — the trust line: the promise as a sentence. */
const trust = await tid("history-trust").textContent();
step("the trust line says how far back this document reaches", /^Every change since \w/.test(trust), trust);

/* 5 — a named version keeps its own row with its name in it, even though
      the ladder would otherwise have thinned that moment away. */
step(
  "a named version shows its name",
  (await tid("history-version-label").textContent()) === "Before the rewrite" &&
    (await page.locator(".history-version-pin").count()) >= 1,
);
await page.screenshot({ path: SHOTS + "versions-01-rail.png" });

/* 6 — selecting a version shows it IN the document area, read-only, and the
      live editor is hidden rather than replaced. */
const liveText = await page.locator(".editor-wrap .milkdown").first().innerText();
await tid("history-version").nth(3).click(); // the oldest — "the first text"
await poll(async () => (await tid("version-preview").count()) === 1);
await poll(async () => (await tid("version-preview").innerText()).includes("the first text"));
const bannerText = await tid("version-banner").textContent();
step(
  "a version renders in the document area, read-only, under its banner",
  bannerText.startsWith("Viewing the version from") &&
    (await page.locator(".editor-wrap.is-version-preview").count()) === 1 &&
    (await page.locator(".version-preview .ProseMirror").first().getAttribute("contenteditable")) === "false" &&
    (await lastVersionCall("versions_read")).args.root === "/docs",
);
// Hidden, not merely covered: with the live editor still laid out the
// preview lands below it, out of sight.
const liveShown = await page.evaluate(() =>
  [...document.querySelectorAll(".editor-wrap.is-version-preview > :not(.version-preview)")].some(
    (el) => el.querySelector(".ProseMirror[contenteditable=true]") && getComputedStyle(el).display !== "none",
  ),
);
const previewTop = await tid("version-preview").evaluate((el) => el.getBoundingClientRect().top);
const wrapTop = await page.locator(".editor-wrap.is-version-preview").evaluate((el) => el.getBoundingClientRect().top);
step(
  "the live editor is hidden while a version shows, and the version is where it was",
  !liveShown && previewTop - wrapTop < 80,
  `live editor shown: ${liveShown}, preview ${Math.round(previewTop - wrapTop)}px below the top`,
);
await page.screenshot({ path: SHOTS + "versions-02-preview.png" });

/* 7 — Show changes: the same version as a unified diff, additions marked. */
await tid("show-changes").click();
await poll(async () => (await tid("version-diff").count()) === 1);
const addLines = await page.locator(".version-diff-line.is-add").allTextContents();
step(
  "Show changes swaps the preview for a diff with its + lines marked",
  addLines.some((l) => l.startsWith("+the current text")) &&
    (await page.locator(".version-diff-line.is-del").count()) === 1 &&
    (await lastVersionCall("versions_diff")).args.from === "d".repeat(64),
);
await tid("show-changes").click();
await poll(async () => (await tid("version-diff").count()) === 0);

/* 8 — Esc goes back to now, and the live document is exactly as it was. */
await page.keyboard.press("Escape");
await poll(async () => (await tid("version-preview").count()) === 0);
step(
  "Esc returns to the live document, untouched",
  (await page.locator(".editor-wrap .milkdown").first().innerText()) === liveText &&
    (await tid("history-rail").count()) === 1,
);

/* 9 — Make a copy: the version written beside the original, opened in a tab.
      This is the only way a history forks, and it forks into a file. */
await tid("history-version").nth(3).click();
await poll(async () => (await tid("version-preview").count()) === 1);
await tid("copy-version").click();
await poll(async () => (await page.evaluate(() => window.__writes.filter((p) => p.includes("(version ")).length)) === 1);
const copyPath = await page.evaluate(() => window.__writes.filter((p) => p.includes("(version ")).at(-1));
await poll(async () => (await page.locator(".tab.is-active .tab-label").textContent()).includes("version"));
step(
  "Make a copy writes the version beside the original and opens it",
  copyPath.startsWith("/docs/other (version ") &&
    copyPath.endsWith(".md") &&
    !copyPath.includes(":") &&
    (await page.evaluate((p) => window.__fs.get(p), copyPath)) === "# Other\n\nthe first text\n",
  copyPath,
);

/* 10 — back on the document, restore: one command, and the file on disk
       becomes the old version. */
await page.locator(".tab", { hasText: "other" }).first().locator(".tab-main").click();
await poll(async () => (await tid("history-rail").count()) === 1);
await poll(async () => (await tid("history-version").count()) >= 4);
await tid("history-version").last().click();
await poll(async () => (await tid("version-preview").count()) === 1);
await tid("restore-version").click();
await poll(async () => (await page.evaluate(() => window.__fs.get("/docs/other.md"))) === "# Other\n\nthe first text\n");
const restoreCall = await lastVersionCall("versions_restore_file");
await poll(async () => (await page.locator(".toast").count()) === 1);
const toast = await page.locator(".toast-text").textContent();
step(
  "Restore is one command: the version's hash and its ts, and the file is written",
  restoreCall.args.path === "/docs/other.md" &&
    restoreCall.args.hash === "d".repeat(64) &&
    typeof restoreCall.args.ts === "number" &&
    restoreCall.args.text === null &&
    toast.startsWith("Restored the version from"),
  toast,
);

/* 11 — the restore left both states behind, and the rail says where the
       newest one came from. The preview closed; the live document reloaded. */
await poll(async () => (await tid("history-restored-from").count()) === 1);
step(
  "the rail gains a row that says what it was restored from, and nothing was removed",
  (await tid("version-preview").count()) === 0 &&
    (await tid("history-restored-from").textContent()).startsWith("restored from") &&
    (await tid("history-version").count()) >= 6 &&
    (await page.locator(".editor-wrap .milkdown").first().innerText()).includes("the first text"),
);
await page.screenshot({ path: SHOTS + "versions-03-restored.png" });

/* 12 — Undo is another restore, of the state the first one left. */
await page.locator(".toast-btn", { hasText: "Undo" }).click();
await poll(async () => (await versionCalls("versions_restore_file")).length === 2);
const undo = await lastVersionCall("versions_restore_file");
await poll(async () => (await page.evaluate(() => window.__fs.get("/docs/other.md"))) === "# Other\n\nthe current text\n");
step(
  "Undo restores the state the restore left — the same command, pointed back",
  undo.args.hash === "a".repeat(64) && undo.args.hash !== restoreCall.args.hash,
);

/* 13 — Name this version: a pinned moment with a name, in the list. */
await tid("name-version-input").fill("Before the rewrite II");
await page.keyboard.press("Enter");
await poll(async () => (await versionCalls("versions_capture_now")).length === 1);
const named = await lastVersionCall("versions_capture_now");
await poll(async () => (await page.locator(".history-version-label").first().textContent()) === "Before the rewrite II");
step(
  "Name this version pins the moment under the name given",
  named.args.label === "Before the rewrite II" &&
    named.args.reason === "manual" &&
    named.args.root === "/docs" &&
    (await tid("name-version-input").inputValue()) === "",
);

/* 14 — the rail closes, then ⌘⌥H opens it again for whatever is open. */
await page.locator(".history-rail-close").click();
await poll(async () => (await tid("history-rail").count()) === 0);
await page.keyboard.press("Meta+Alt+KeyH");
await poll(async () => (await tid("history-rail").count()) === 1);
await page.keyboard.press("Meta+Alt+KeyH");
await poll(async () => (await tid("history-rail").count()) === 0);
step("⌘⌥H toggles the rail for the open document", true);

/* 15 — the tab's own menu is the second way in: after its Close items, a
       document's tab offers Finder and its history — and, in a folder that
       is not connected, no link and no path. */
await page.locator(".tab.is-active").click({ button: "right" });
await poll(async () => (await page.locator(".tree-context-menu").count()) === 1);
const fileTabMenu = await page.locator(".tree-context-menu .sidebar-menu-item").allTextContents();
await page.locator(".tree-context-menu .sidebar-menu-item", { hasText: "Version history" }).click();
await poll(async () => (await tid("history-rail").count()) === 1);
step(
  "the tab's right-click menu: Close items, Finder, history (no link or path unconnected) — and it opens the rail",
  JSON.stringify(fileTabMenu) ===
    JSON.stringify([
      "Close",
      "Close other tabs",
      "Close tabs to the right",
      "Close all tabs",
      "Reveal in Finder",
      "Version history…",
    ]) && (await tid("history-rail").count()) === 1,
  fileTabMenu.join(" · "),
);
await page.locator(".history-rail-close").click();
await poll(async () => (await tid("history-rail").count()) === 0);

/* 16 — an untitled note has no history: it is unsaved until it is a file,
       and gone when its tab closes. Its tab's menu has only the Close items
       and ⌘⌥H does nothing. */
await page.keyboard.press("Meta+KeyN");
await poll(async () => (await page.locator(".tab.is-active .tab-label").innerText()) === "Untitled");
await page.locator(".tab.is-active").click({ button: "right" });
await poll(async () => (await page.locator(".tree-context-menu").count()) === 1);
const noteTabMenu = await page.locator(".tree-context-menu .sidebar-menu-item").allTextContents();
await page.keyboard.press("Escape");
await poll(async () => (await page.locator(".tree-context-menu").count()) === 0);
await page.keyboard.press("Meta+Alt+KeyH");
await page.waitForTimeout(200);
step(
  "an untitled note has no version history, from its tab or from ⌘⌥H",
  noteTabMenu.every((l) => l.startsWith("Close")) && (await tid("history-rail").count()) === 0,
  noteTabMenu.join(" · "),
);
await page.keyboard.press("Meta+KeyW"); // nothing typed: it closes without a question
await poll(async () => (await page.locator(".tab-label", { hasText: "Untitled" }).count()) === 0);

/* 17 — a version another Mac mirrored: the same rail, the same reads. What
   the cloud adds is depth, and it arrives looking like everything else. */
await page.evaluate(() => {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const h = window.__versions.histories["/docs/other.md"];
  h.versions = [
    ...h.versions.slice(0, 2),
    {
      ts: midnight.getTime() - 86400000 + 17 * 3600000,
      hash: "f".repeat(64),
      size: 25,
      by: "Sherin's iMac",
      reason: "interval",
      label: null,
      pinned: false,
      restoredFrom: null,
      path: "other.md",
      source: "cloud",
      current: false,
    },
    ...h.versions.slice(2),
  ];
  // With a table long enough to scroll past the top of the pane.
  window.__versions.blobs["f".repeat(64)] =
    "# Other\n\nwritten on the iMac\n\n| Row | Name |\n| --- | --- |\n" + Array.from({ length: 80 }, (_, i) => `| ${i + 1} | Name ${i + 1} |`).join("\n") + "\n";
});
await openRail("/docs/other.md");
await poll(async () => (await page.locator('[data-source="cloud"]').count()) === 1);
const mirroredRow = await page.locator('[data-source="cloud"]').textContent();
const bothCounted = await tid("history-trust").textContent();
await page.locator('[data-source="cloud"]').click();
await poll(async () => (await tid("version-preview").innerText()).includes("written on the iMac"));
step(
  "a version another Mac made rides the same rail: its device, its reason, read through the store and comparable",
  mirroredRow.includes("Sherin's iMac") &&
    mirroredRow.includes("while editing") &&
    bothCounted.includes("1 in the cloud") &&
    (await page.evaluate(() => window.__versions.calls.filter((c) => c.cmd === "versions_read").at(-1)?.args.hash)) ===
      "f".repeat(64) &&
    (await tid("show-changes").count()) === 1,
  `${mirroredRow} / ${bothCounted}`,
);
await page.screenshot({ path: SHOTS + "versions-04-cloud.png" });

/* 17b — an old version's table keeps its header row in view while its rows
   go by: the banner stands above the pane's scroller, not over its top. */
const headInView = await page.evaluate(async () => {
  const wrap = document.querySelector(".editor-wrap.is-version-preview");
  const table = wrap.querySelector(".version-preview .dk-table table");
  const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  wrap.scrollTop += table.getBoundingClientRect().top - wrap.getBoundingClientRect().top + 400;
  await frame();
  await frame();
  const at = wrap.getBoundingClientRect();
  const banner = document.querySelector('[data-testid="version-banner"]').getBoundingClientRect();
  const head = document.elementFromPoint(table.getBoundingClientRect().left + 30, at.top + 10)?.closest(".dk-table-head");
  return {
    words: head ? [...head.querySelectorAll(".dk-table-cell")].map((cell) => cell.textContent) : null,
    top: head ? Math.round(head.getBoundingClientRect().top - at.top) : null,
    bannerAbove: banner.height > 0 && banner.bottom <= at.top + 0.5,
  };
});
step(
  "an old version's table keeps its header row in view, at the top of the pane and under no banner",
  JSON.stringify(headInView.words) === JSON.stringify(["Row", "Name"]) && headInView.top === 0 && headInView.bannerAbove,
  JSON.stringify(headInView),
);

/* 18 — the sync manifest is out of the history business. Every row
   the rail has shown, on every document walked so far, came out of a version
   store — this Mac's or a mirrored one — and nothing has asked the manifest
   for a revision at any point in this session. */
step(
  "the rail's whole answer is the version store: the manifest is never asked for a revision",
  (await page.evaluate(() =>
    window.__cloud.calls.every((c) => c.cmd !== "cloud_history" && c.cmd !== "cloud_revision"),
  )) &&
    (await page.evaluate(() =>
      window.__versions.calls.filter((c) => c.cmd === "versions_history").length > 1,
    )),
);

/* ---------- The workspace, as it was -------- */

const openRootMenu = async () => {
  await page.keyboard.press("Escape");
  // Right-click on the tree's empty space targets the workspace root; the
  // row handlers stopPropagation, so dispatching on the body itself is the
  // same gesture without depending on where the rows happen to end.
  await page.locator(".sidebar-body").dispatchEvent("contextmenu", { clientX: 40, clientY: 420, bubbles: true });
  await poll(async () => (await page.locator(".sidebar-menu-item").count()) > 0);
};

/* 19 — the way in. The whole folder's timeline is on the root's menu, for
   any folder: like a document's history, it is not a cloud feature. The
   tree never says "Workspace": a folder that is not connected calls it the
   folder's, and the modal is named after the folder. */
await tid("history-rail").locator(".history-rail-close").click();
await poll(async () => (await tid("history-rail").count()) === 0);
await openRootMenu();
const rootMenu = await page.locator(".sidebar-menu-item").allTextContents();
step(
  "the sidebar root offers Folder history…, and no Recently deleted while nothing is",
  rootMenu.includes("Folder history…") &&
    !rootMenu.some((t) => /workspace/i.test(t)) &&
    !rootMenu.some((t) => t.startsWith("Recently deleted")) &&
    (await tid("recently-deleted-button").count()) === 0,
  rootMenu.join(" | "),
);

/* 20 — the timeline, and what a moment would cost. Nothing has happened
   yet: the modal says what a restore WOULD do, in three lists. */
await page.locator(".sidebar-menu-item", { hasText: "Folder history" }).click();
await poll(async () => (await tid("workspace-history").count()) === 1);
const timelineTitle = (await tid("workspace-history").locator(".modal-title").textContent()).trim();
const deltas = await page.locator('[data-testid="ws-delta"]').allTextContents();
const namedRow = page.locator('[data-testid="ws-snapshot"]', { hasText: "Before the rewrite" });
await namedRow.click();
await poll(async () => (await page.locator('[data-testid="ws-file"]').count()) === 3);
const kinds = await page.locator('[data-testid="ws-file"]').evaluateAll((els) =>
  els.map((e) => `${e.dataset.kind}:${e.dataset.path}`),
);
step(
  "the timeline is named after the folder, groups moments by day with what each changed, and a moment shows changed / comes back / to the Trash",
  timelineTitle === "docs history" &&
    deltas.some((d) => d.includes("+1")) &&
    kinds.includes("changed:other.md") &&
    kinds.includes("missing:Projects/plan.md") &&
    kinds.includes("added:third.md") &&
    (await tid("ws-undoable").textContent()).includes("can be undone"),
  `${deltas.join(" / ")} — ${kinds.join(", ")}`,
);
await page.screenshot({ path: SHOTS + "versions-05-workspace.png" });

/* 21 — a partial restore. Untick everything but one file: the confirm
   states the real counts, in the app's own chrome, and exactly that one
   path moves. */
for (const path of ["Projects/plan.md", "third.md"]) {
  await page.locator(`[data-testid="ws-file"][data-path="${path}"] input`).click();
}
await tid("ws-restore-selected").click();
await poll(async () => (await tid("ws-confirm").count()) === 1);
const confirmText = await page.locator(".ws-confirm-text").textContent();
await tid("ws-confirm-yes").click();
await poll(async () => (await page.evaluate(() => window.__versions.restores.length)) === 1);
const partial = await page.evaluate(() => window.__versions.restores.at(-1));
step(
  "Restore selected confirms with the real counts and touches only the ticked path",
  confirmText.trim() === "Write 1 file?" &&
    JSON.stringify(partial.paths) === JSON.stringify(["other.md"]) &&
    partial.written.length === 1 &&
    partial.trashed.length === 0,
  `${confirmText} → ${JSON.stringify(partial)}`,
);

/* 22 — the whole moment. Restore all is the same act at folder scale: it
   states everything it will do, writes, trashes, and the tree refreshes off
   `versions-applied` — the same event a file restore emits. */
await page.evaluate(() => {
  window.__treeCalls = 0;
});
await tid("ws-restore-all").click();
await poll(async () => (await tid("ws-confirm").count()) === 1);
const allText = await page.locator(".ws-confirm-text").textContent();
await tid("ws-confirm-yes").click();
await poll(async () => (await page.evaluate(() => window.__versions.restores.length)) === 2);
const whole = await page.evaluate(() => window.__versions.restores.at(-1));
const refreshed = await poll(async () => (await page.evaluate(() => window.__treeCalls)) > 0);
const undoToast = await poll(async () =>
  (await page.locator(".toast").last().innerText()).includes("moved to the Trash"),
);
step(
  "Restore all says what it will do, does it, and the tree refreshes with an Undo offered",
  allText.trim() === "Write 1 file, bring back 1, move 1 to the Trash?" &&
    whole.paths === null &&
    whole.written.length === 2 &&
    whole.trashed.length === 1 &&
    refreshed &&
    undoToast &&
    (await page.locator(".toast").last().innerText()).includes("Undo"),
  `${allText} → ${JSON.stringify(whole)}`,
);

/* 23 — Recently deleted. The row is the point: it appears at the
   foot of the tree only when there is something in it, with the count. */
await page.locator(".modal-close").click();
await poll(async () => (await tid("workspace-history").count()) === 0);
await page.evaluate(() => {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  window.__versions.deleted = [
    { path: "Projects/gone.md", lastSeenMs: midnight.getTime() - 3600000, hash: "9".repeat(64), size: 120 },
    { path: "Projects/gone.meta.jsonl", lastSeenMs: midnight.getTime() - 3600000, hash: "8".repeat(64), size: 60 },
  ];
  window.__versions.blobs["9".repeat(64)] = "# Gone\n\nthe note that was deleted\n";
  window.__versions.blobs["8".repeat(64)] = '{"doklin":"meta","v":1}\n';
  window.__emit("versions-applied", { root: "/docs", paths: [] });
});
await poll(async () => (await tid("recently-deleted-button").count()) === 1);
const footerLabel = await tid("recently-deleted-button").getAttribute("aria-label");
const footerCount = await tid("recently-deleted-button").innerText();
await tid("recently-deleted-button").click();
await poll(async () => (await tid("recently-deleted").count()) === 1);
const deletedRow = await tid("deleted-row").innerText();
step(
  "a deleted note and its sidecar are one row and one in the count in the sidebar's footer bar, with its old folder and when it was last seen",
  footerLabel === "Recently deleted (1)" &&
    footerCount.trim() === "1" &&
    (await tid("deleted-row").count()) === 1 &&
    deletedRow.includes("gone") &&
    deletedRow.includes("Projects") &&
    deletedRow.includes("last seen"),
  `${footerLabel} [${footerCount.trim()}] / ${deletedRow.replace(/\n/g, " ")}`,
);
await page.screenshot({ path: SHOTS + "versions-06-deleted.png" });

/* 24 — Open. The last content, read-only, in the same preview a version
   gets — the file has no tab of its own to stand in, so it shows over the
   focused pane. */
await tid("deleted-open").click();
await poll(async () => (await tid("version-preview").count()) === 1);
const gonePreview = await tid("version-preview").innerText();
step(
  "Open shows what the file last held, read-only",
  gonePreview.includes("the note that was deleted") &&
    (await page.evaluate(() => window.__versions.calls.filter((c) => c.cmd === "versions_read").at(-1)?.args.hash)) ===
      "9".repeat(64),
  gonePreview.slice(0, 60),
);

/* 25 — Restore. It goes back to the path it had; when something else lives
   there now, both survive and the copy is named. */
await tid("back-to-now").click();
await poll(async () => (await tid("version-preview").count()) === 0);
await tid("deleted-restore").click();
await poll(async () => (await page.evaluate(() => window.__versions.calls.some((c) => c.cmd === "versions_restore_file" && c.args.path.includes("gone")))));
const back = await page.evaluate(() =>
  window.__versions.calls.filter((c) => c.cmd === "versions_restore_file").at(-1),
);
// And again, now that the path is taken: the restore lands beside it.
await page.evaluate(() => {
  window.__fs.set("/docs/Projects/gone.md", "something else lives here now\n");
  window.__emit("versions-applied", { root: "/docs", paths: [] });
});
await poll(async () => (await tid("deleted-row").count()) === 1);
await tid("deleted-restore").click();
await poll(async () =>
  (await page.evaluate(
    () => window.__versions.calls.filter((c) => c.cmd === "versions_restore_file").at(-1)?.args.path,
  )) !== back.args.path,
);
const restores = await page.evaluate(() =>
  window.__versions.calls.filter((c) => c.cmd === "versions_restore_file").map((c) => c.args.path),
);
const collided = restores.at(-1);
step(
  "Restore puts a deleted note back where it was with its sidecar, written first, and both beside it when the path is taken",
  back.args.path === "/docs/Projects/gone.md" &&
    back.args.hash === "9".repeat(64) &&
    JSON.stringify(restores.slice(-4)) ===
      JSON.stringify([
        "/docs/Projects/gone.meta.jsonl",
        "/docs/Projects/gone.md",
        "/docs/Projects/gone (restored).meta.jsonl",
        "/docs/Projects/gone (restored).md",
      ]),
  `${back.args.path} → ${collided}; ${restores.join(", ")}`,
);

/* ---------- Phase 5: the settings, the space, the copy you keep ---------- */

const openVersionsSettings = async () => {
  await page.keyboard.press("Escape");
  await page.locator(".settings-fab").click();
  await poll(async () => (await tid("settings-versions").count()) === 1);
  await tid("settings-versions").click();
  await poll(async () => (await tid("versions-settings").count()) === 1);
};

/* 26 — the way in, and the trust line. The gear says how far back this
   folder keeps and what that costs, before offering to change either. */
await openVersionsSettings();
const here = await tid("vs-here").innerText();
step(
  "the gear opens Versions: what this folder keeps, what it costs, how far back",
  here.includes("4 versions") && here.includes("MB") && here.includes("kept 90 days"),
  here,
);

/* 27 — a horizon is one click, it issues the command with the days the
   button says, and `forever` is a real answer rather than the absence of
   one. */
await tid("vs-local-horizon").locator('[data-days="30"]').click();
await poll(async () => (await lastVersionCall("versions_set_horizon")) !== undefined);
const shorter = await lastVersionCall("versions_set_horizon");
await poll(async () => (await tid("vs-here").innerText()).includes("kept 30 days"));
await tid("vs-local-horizon").locator('[data-days="forever"]').click();
await poll(async () => (await tid("vs-here").innerText()).includes("kept forever"));
const forever = await lastVersionCall("versions_set_horizon");
step(
  "a horizon is set per folder, and forever is null rather than a missing field",
  shorter.args.root === "/docs" &&
    shorter.args.days === 30 &&
    forever.args.days === null &&
    (await tid("vs-local-horizon").locator('[data-days="forever"]').getAttribute("aria-pressed")) === "true",
  `${shorter.args.days} → ${forever.args.days}`,
);
await page.screenshot({ path: SHOTS + "versions-07-settings.png" });

/* 28 — the export: a folder picker, one command, progress while it runs and
   a sentence when it lands. */
await tid("vs-export").click();
await poll(async () => (await tid("vs-exported").count()) === 1);
const wrote = await tid("vs-exported").innerText();
const exportCall = await lastVersionCall("versions_export");
step(
  "Export asks where, then writes one archive and says what went into it",
  exportCall.args.root === "/docs" &&
    exportCall.args.dest === "/Users/me/Downloads" &&
    wrote.includes("12 files") &&
    wrote.includes("MB"),
  `${exportCall.args.dest} — ${wrote}`,
);

/* 29 — Other folders. The store whose folder is gone says so and can be
   forgotten; the open one can't, because a running versioner owns it. */
const rows = tid("vs-store");
const openRow = rows.filter({ has: page.locator('[data-testid="vs-store-open"]') });
const orphan = page.locator('[data-testid="vs-store"][data-key="r-old"]');
step(
  "every store is listed with its size; the open one offers no Forget",
  (await rows.count()) === 2 &&
    (await openRow.count()) === 1 &&
    (await orphan.innerText()).includes("that folder is gone") &&
    (await orphan.locator('[data-testid="vs-forget"]').count()) === 1 &&
    (await openRow.locator('[data-testid="vs-forget"]').count()) === 0,
  (await rows.allInnerTexts()).join(" | ").replace(/\n/g, " "),
);
await orphan.locator('[data-testid="vs-forget"]').click();
await poll(async () => (await tid("vs-forget-warn").count()) === 1);
const warned = await tid("vs-forget-warn").innerText();
await tid("vs-forget-yes").click();
await poll(async () => (await tid("vs-store").count()) === 1);
step(
  "Forget confirms in the app's own chrome, says the folder is safe, then removes just that store",
  warned.includes("for good") &&
    warned.includes("folder itself is never touched") &&
    (await page.evaluate(() => window.__versions.forgotten)).join() === "r-old" &&
    (await tid("vs-store").getAttribute("data-key")) === "r-docs",
  warned,
);

/* 30 — the second horizon. It appears only for a connected workspace whose
   mirror has run, and setting it is a CAS on the bucket, not a per-Mac
   preference. It is asked of Library's store: a connected workspace's top
   has no history of its own. */
step(
  "with nothing connected there is no cloud horizon to set",
  (await tid("vs-cloud-horizon").count()) === 0,
);
await tid("versions-settings").locator(".modal-close").click();
await poll(async () => (await tid("versions-settings").count()) === 0);
await page.evaluate(() => {
  window.__setStatuses([
    {
      root: "/docs",
      domain: "notes.example.com",
      endpoint: "https://notes.example.com",
      wsId: "ws-1",
      name: "Docs",
      phase: "idle",
      lastSyncMs: Date.now(),
      error: null,
      pendingDeletes: 0,
      pendingAdds: 0,
      usage: { mode: "normal", cause: null, today: 0, fleetToday: null, cap: 100000, plan: "free", resumesAt: null, waiting: 0, liftable: false, lifted: false },
      workerVersion: 3,
      versions: { mirrored: 4, cloud: 212, lastMirrorMs: Date.now(), horizonDays: null },
      public: [],
      presence: [],
      leases: [],
      notifications: { unread: 0, latest: 0 },
      push: { on: true, signedUp: false },
      spaces: [],
      can: [],
    },
  ]);
});
await openVersionsSettings();
await poll(async () => (await tid("vs-cloud-horizon").count()) === 1);
const bucket = await tid("vs-cloud").innerText();
await tid("vs-cloud-horizon").locator('[data-days="365"]').click();
await poll(async () => (await lastVersionCall("versions_set_cloud_horizon")) !== undefined);
const cloudSet = await lastVersionCall("versions_set_cloud_horizon");
await poll(async () => (await tid("vs-cloud").innerText()).includes("kept a year"));
step(
  "a connected workspace gets the bucket's horizon too, and every Mac reads the same answer",
  bucket.includes("212 versions") &&
    bucket.includes("kept forever") &&
    cloudSet.args.root === "/docs/Library" &&
    cloudSet.args.days === 365,
  bucket,
);
await page.screenshot({ path: SHOTS + "versions-08-cloud-horizon.png" });

await settle();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
