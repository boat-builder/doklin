// Drives the version history rail in Chromium (cloud.html boots the REAL
// <App/> over an IPC stub whose versions_* commands answer from a scripted
// store, and whose restore actually writes the file and emits
// `versions-applied`). What this proves: history is not a cloud feature, a
// version is read where the document is, and a restore is undoable.
//
// The walk: the rail from the sidebar with NO cloud connected, its day
// groups with an older day closed, the promise over them and how far back they
// go, the in-place read-only preview with what a restore would change marked
// in it, the live editor surviving it, Esc, Restore + the toast's Undo, Make a
// copy, naming a version, the tab menu and ⌥⇧⌘H, an untitled note having none,
// the line over the note that says who edited it last, and versions the
// domain keeps, with who made each.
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

await page.addInitScript(() => {
  // The status of this folder's workspace, when a step connects it.
  window.__connected = () => ({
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
    me: "Ada",
    meId: "m-owner",
    tags: [{ name: "Status", values: ["draft", "live"] }],
    public: [],
    presence: [],
    leases: [],
    notifications: { unread: 0, latest: 0 },
    push: { on: true, signedUp: false },
    spaces: [],
    can: [],
  });
});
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
// The document as its newest version has it.
await page.evaluate(() => window.__fs.set("/docs/other.md", window.__versions.blobs["a".repeat(64)]));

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

/* 3 — the list: today and yesterday open, an older day one row with its
      count until it is pressed. Nobody is named in a folder that is on this
      Mac alone, so a row is its time. */
await poll(async () => (await page.locator(".history-day").count()) === 3);
const dayLabels = await page.locator(".history-day-head").allTextContents();
const openRows = await tid("history-version").count();
await tid("history-day").click();
await poll(async () => (await tid("history-version").count()) === openRows + 1);
step(
  "day groups: Today, Yesterday, then one row per older day that opens",
  dayLabels[0] === "Today" && dayLabels[1] === "Yesterday" && /^\w+, .*1 version$/.test(dayLabels[2]) && openRows === 3 &&
    (await tid("history-rail").locator(".member-avatar").count()) === 0 &&
    (await tid("history-version-name").first().textContent()) === "11:00 AM",
  dayLabels.join(" | "),
);

/* 4 — the promise over the list, and how far back it goes under it. */
const promise = await tid("history-promise").textContent();
const foot = await tid("history-foot").textContent();
step(
  "the rail promises that nothing is lost and says how far back it goes",
  promise === "Restoring never removes a version, so you can always come back." && /^Versions go back to \w/.test(foot),
  foot,
);

/* 5 — a named version shows its name, pinned. */
step(
  "a named version shows its name",
  (await page.locator(".history-version-name.is-label").textContent()) === "Before the rewrite" &&
    (await page.locator(".history-version-pin").count()) === 1,
);
await page.screenshot({ path: SHOTS + "versions-01-rail.png" });

/* 6 — selecting a version shows it IN the document area, read-only, and the
      live editor is hidden rather than replaced. */
const liveText = await page.locator(".editor-wrap .milkdown").first().innerText();
await tid("history-version").nth(3).click(); // the oldest — "the first text"
await poll(async () => (await tid("version-preview").count()) === 1);
await poll(async () => (await tid("version-preview").innerText()).includes("first"));
const bannerText = await tid("version-banner").textContent();
await poll(async () => (await page.locator(".version-preview .dk-note-title textarea").count()) === 1);
step(
  "a version renders in the document area, read-only, under its banner",
  bannerText.startsWith("The version from") &&
    (await page.locator(".version-preview .dk-note-title textarea").inputValue()) === "other" &&
    (await page.locator(".editor-wrap.is-version-preview").count()) === 1 &&
    (await page.locator(".version-preview .ProseMirror").first().getAttribute("contenteditable")) === "false" &&
    (await lastVersionCall("versions_read")).args.root === "/docs" &&
    (await lastVersionCall("versions_read")).args.version.hash === "d".repeat(64),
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

/* 7 — what putting it back would change is marked in the version itself:
      what comes back, and what goes away, struck. Off, it is the version. */
await poll(async () => (await page.locator(".version-preview .dk-back").count()) > 0);
const comesBack = await page.locator(".version-preview .dk-back").allTextContents();
const goesAway = await page.locator(".version-preview .dk-gone").allTextContents();
const legend = await tid("version-legend").innerText();
await tid("show-changes").click();
await poll(async () => (await page.locator(".version-preview .dk-back, .version-preview .dk-gone").count()) === 0);
const plainText = await page.locator(".version-preview .ProseMirror").innerText();
await tid("show-changes").click();
await poll(async () => (await page.locator(".version-preview .dk-gone").count()) > 0);
step(
  "the version marks what comes back and what goes away, in place, and Show changes turns the marks off",
  comesBack.join("") === "first" &&
    goesAway.join("") === "current" &&
    legend.includes("comes back if you restore") &&
    legend.includes("goes away") &&
    plainText.includes("the first text") &&
    !plainText.includes("current") &&
    (await page.evaluate(() => window.__fs.get("/docs/other.md"))) === "# Other\n\nthe current text\n",
  `${comesBack.join("|")} / ${goesAway.join("|")} / ${legend.replace(/\n/g, " ")}`,
);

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
  "Restore is one command and no question: the version as it was listed, and the file is written",
  restoreCall.args.path === "/docs/other.md" &&
    restoreCall.args.root === "/docs" &&
    restoreCall.args.version.hash === "d".repeat(64) &&
    typeof restoreCall.args.version.ts === "number" &&
    JSON.stringify(Object.keys(restoreCall.args.version).sort()) === JSON.stringify(["hash", "kept", "path", "ts"]) &&
    toast.startsWith("Restored the version from") &&
    toast.endsWith("is still in the history."),
  toast,
);

/* 11 — the restore left both states behind, and the rail says where the
       newest one came from. The preview closed; the live document reloaded. */
await poll(async () => (await tid("history-restored-from").count()) === 1);
await poll(async () => (await tid("history-version").count()) === 5);
step(
  "the rail gains a row that says what it was restored from, and nothing was removed",
  (await tid("version-preview").count()) === 0 &&
    (await tid("history-restored-from").textContent()).startsWith("Restored from") &&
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
  undo.args.version.hash === "a".repeat(64) && undo.args.path === "/docs/other.md",
);

/* 13 — a version is named in its row: pinned under that name, kept for good.
       Emptied, the name goes. */
const namedNow = () => page.locator(".history-version-name.is-label").allTextContents();
const nameRow = async (nth, name) => {
  await tid("history-version").nth(nth).hover();
  await tid("history-version").nth(nth).locator('[data-testid="name-version"]').click();
  await tid("name-version-input").fill(name);
  await page.keyboard.press("Enter");
};
await nameRow(1, "Before the rewrite II");
await poll(async () => (await namedNow()).includes("Before the rewrite II"));
const named = await lastVersionCall("versions_name");
const both = await namedNow();
await nameRow(1, "");
await poll(async () => (await namedNow()).length === 1);
step(
  "a version is named in its row, and the name taken off again",
  named.args.name === "Before the rewrite II" &&
    named.args.root === "/docs" &&
    named.args.current === false &&
    both.length === 2 &&
    (await lastVersionCall("versions_name")).args.name === null,
  both.join(" | "),
);

/* 14 — the rail closes, then ⌥⇧⌘H opens it again for whatever is open. */
await page.locator(".history-rail-close").click();
await poll(async () => (await tid("history-rail").count()) === 0);
await page.keyboard.press("Meta+Alt+Shift+KeyH");
await poll(async () => (await tid("history-rail").count()) === 1);
await page.keyboard.press("Meta+Alt+Shift+KeyH");
await poll(async () => (await tid("history-rail").count()) === 0);
step("⌥⇧⌘H toggles the rail for the open document", true);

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
       and ⌥⇧⌘H does nothing. */
await page.keyboard.press("Meta+KeyN");
await poll(async () => (await page.locator(".tab.is-active .tab-label").innerText()) === "Untitled");
await page.locator(".tab.is-active").click({ button: "right" });
await poll(async () => (await page.locator(".tree-context-menu").count()) === 1);
const noteTabMenu = await page.locator(".tree-context-menu .sidebar-menu-item").allTextContents();
await page.keyboard.press("Escape");
await poll(async () => (await page.locator(".tree-context-menu").count()) === 0);
await page.keyboard.press("Meta+Alt+Shift+KeyH");
await page.waitForTimeout(200);
step(
  "an untitled note has no version history, from its tab or from ⌥⇧⌘H",
  noteTabMenu.every((l) => l.startsWith("Close")) && (await tid("history-rail").count()) === 0,
  noteTabMenu.join(" · "),
);
await page.keyboard.press("Meta+KeyW"); // nothing typed: it closes without a question
await poll(async () => (await page.locator(".tab-label", { hasText: "Untitled" }).count()) === 0);

/* 17 — a version another Mac mirrored: the same rail, the same reads. It
   says which Mac, and can't be named from here. */
await page.evaluate(() => {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const h = window.__versions.histories["/docs/other.md"];
  h.versions = [
    window.__version(Date.now() - 1000, "a".repeat(64), { current: true }),
    window.__version(midnight.getTime() - 86400000 + 17 * 3600000, "f".repeat(64), { device: "Sherin's iMac", source: "cloud" }),
  ];
  // With a table long enough to scroll past the top of the pane.
  window.__versions.blobs["f".repeat(64)] =
    "# Other\n\nwritten on the iMac\n\n| Row | Name |\n| --- | --- |\n" + Array.from({ length: 80 }, (_, i) => `| ${i + 1} | Name ${i + 1} |`).join("\n") + "\n";
});
await openRail("/docs/other.md");
await poll(async () => (await page.locator('[data-source="cloud"]').count()) === 1);
const mirroredRow = await page.locator('[data-source="cloud"]').innerText();
const mirroredNamed = await page.locator('[data-source="cloud"] [data-testid="name-version"]').count();
await page.locator('[data-source="cloud"] .history-version-pick').click();
await poll(async () => (await tid("version-preview").innerText()).includes("written on the iMac"));
step(
  "a version another Mac made rides the same rail: its device, read through the store and comparable",
  mirroredRow.includes("On Sherin's iMac") &&
    mirroredNamed === 0 &&
    (await lastVersionCall("versions_read")).args.version.hash === "f".repeat(64) &&
    (await tid("show-changes").count()) === 1,
  mirroredRow.replace(/\n/g, " "),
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

/* 18 — connected: who edited it last stands over the note, and is the way
   into its versions. What the domain keeps says who made each, and while it
   takes long to answer, what this Mac holds shows, marked as not all of it. */
await tid("back-to-now").click();
await page.locator(".history-rail-close").click();
await poll(async () => (await tid("history-rail").count()) === 0);
const quietChip = await tid("edited-chip").innerText();
await page.evaluate(() => {
  const at = Date.now() - 5 * 60000;
  window.__cloud.facts = { "/docs/other.md": { created: at - 86400000 * 9, createdBy: "m-bob", edited: at, editedBy: "a-helper" } };
  const h = window.__versions.histories["/docs/other.md"];
  h.versions = [
    window.__keptVersion(at, "a".repeat(64), "a-helper", 4, { current: true }),
    window.__keptVersion(at - 60000, "b".repeat(64), "m-owner", 3),
    window.__keptVersion(at - 120000, "c".repeat(64), "m-bob", 2, { label: "Before the rewrite", pinned: true }),
    window.__version(at - 180000, "d".repeat(64)),
  ];
  h.partial = true;
  window.__versions.wait = 1500;
  window.__setStatuses([window.__connected()]);
});
await poll(async () => (await tid("edited-chip").innerText()).includes("Helper"));
const chip = await tid("edited-chip").innerText();
await tid("edited-chip").click();
await poll(async () => (await tid("history-version").count()) === 1);
const waiting = await tid("history-rail").innerText();
await poll(async () => (await tid("history-version").count()) === 4);
const made = (await tid("history-version").allInnerTexts()).map((t) => t.replace(/\n/g, " "));
step(
  "the line over the note says who edited it last and opens its versions, each with who made it",
  quietChip !== chip &&
    chip === "Helper edited 5 min ago" &&
    waiting.includes("Looking for versions made elsewhere…") &&
    /^Helper Now Agent \d/.test(made[0]) &&
    /^A You \d/.test(made[1]) &&
    /^B Before the rewrite Bob \d/.test(made[2]) &&
    /^TM On Test Mac \d/.test(made[3]) &&
    (await tid("history-partial").count()) === 1,
  `${quietChip} → ${chip}: ${made.join(" | ")}`,
);

/* 18b — restoring a version of the domain's names whose it was and whose it
   took the place of; the rail's Now row goes back to the note. */
await tid("history-version").nth(1).locator(".history-version-pick").click();
await poll(async () => (await tid("version-banner").count()) === 1);
const mine = await tid("version-banner").innerText();
await tid("history-version").first().locator(".history-version-pick").click();
await poll(async () => (await tid("version-banner").count()) === 0);
await tid("history-version").nth(1).locator(".history-version-pick").click();
await poll(async () => (await tid("restore-version").isEnabled()));
await page.screenshot({ path: SHOTS + "versions-04b-people.png" });
await tid("restore-version").click();
await poll(async () => (await page.locator(".toast-text", { hasText: "Restored your version" }).count()) === 1);
const said = await page.locator(".toast-text", { hasText: "Restored your version" }).innerText();
step(
  "a restore hands back where the domain keeps the version, and says whose version it replaced",
  mine.startsWith("Your version from") &&
    (await lastVersionCall("versions_restore_file")).args.version.kept.rev === 3 &&
    said.endsWith("Helper’s version is still in the history."),
  said,
);

/* 18c — what is marked is the smallest thing that changed: a word, a list's
   item, a table's cell, a whole block, and the tags over the note. */
await page.evaluate(() => {
  const was = "---\nStatus: draft\n---\n\nWe open with twelve teams.\n\n- Invites\n- Pricing\n- Rota\n\n> A quote\n\n| Step | Owner |\n| --- | --- |\n| Invites | Ada |\n| Press | Scout |\n\nThe end.\n";
  const now = "---\nStatus: live\n---\n\nWe open with forty teams.\n\n- Invites\n- Status page\n- Rota\n\n| Step | Owner |\n| --- | --- |\n| Invites | Maya |\n| Press | Scout |\n\nThe end.\n\nAnd more.\n";
  window.__fs.set("/docs/other.md", now);
  window.__versions.blobs["7".repeat(64)] = now;
  window.__versions.blobs["8".repeat(64)] = was;
  window.__versions.histories["/docs/other.md"].versions = [
    window.__keptVersion(Date.now() - 1000, "7".repeat(64), "m-owner", 9, { current: true }),
    window.__keptVersion(Date.now() - 2000, "8".repeat(64), "m-owner", 8),
  ];
  window.__emit("versions-applied", { root: "/docs", paths: ["/docs/other.md"] });
});
await page.locator(".history-rail-close").click();
await tid("edited-chip").click();
await poll(async () => (await tid("history-version").count()) === 2);
await tid("history-version").nth(1).locator(".history-version-pick").click();
await poll(async () => (await page.locator(".version-preview td.dk-back, .version-preview .dk-back").count()) >= 4);
const marksOf = (fate) =>
  page.locator(`.version-preview .ProseMirror .${fate}`).evaluateAll((els) =>
    els.filter((el) => !el.parentElement.closest(".dk-back, .dk-gone")).map((el) => el.textContent.trim()),
  );
const back = await marksOf("dk-back");
const gone = await marksOf("dk-gone");
const tagsThen = await page.locator(".version-preview .version-head.is-back").innerText();
const tagsNow = await tid("version-head-now").innerText();
step(
  "what is marked is the word, the item, the cell, the block and the tags that changed, and no more",
  JSON.stringify(back) === JSON.stringify(["twelve", "Pricing", "A quote", "Ada"]) &&
    JSON.stringify(gone) === JSON.stringify(["forty", "Status page", "Maya", "And more."]) &&
    /Status\s+draft/.test(tagsThen) &&
    /Status\s+live/.test(tagsNow),
  `${back.join(" | ")} / ${gone.join(" | ")} / ${tagsThen} → ${tagsNow}`,
);
await page.screenshot({ path: SHOTS + "versions-04c-marks.png" });
await tid("back-to-now").click();
await page.evaluate(() => {
  window.__setStatuses([]);
  window.__versions.wait = 0;
});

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
    (await tid("version-banner").innerText()).startsWith("Deleted. Last seen") &&
    (await lastVersionCall("versions_read")).args.version.hash === "9".repeat(64),
  gonePreview.slice(0, 60),
);

/* 25 — Restore. It goes back to the path it had; when something else lives
   there now, both survive and the copy is named. */
await tid("back-to-now").click();
await poll(async () => (await tid("version-preview").count()) === 0);
await tid("deleted-restore").click();
await poll(async () => (await page.evaluate(() => window.__versions.calls.some((c) => c.cmd === "versions_restore_file" && c.args.path.includes("gone")))));
const putBack = await page.evaluate(() =>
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
  )) !== putBack.args.path,
);
const restores = await page.evaluate(() =>
  window.__versions.calls.filter((c) => c.cmd === "versions_restore_file").map((c) => c.args.path),
);
const collided = restores.at(-1);
step(
  "Restore puts a deleted note back where it was with its sidecar, written first, and both beside it when the path is taken",
  putBack.args.path === "/docs/Projects/gone.md" &&
    putBack.args.version.hash === "9".repeat(64) &&
    JSON.stringify(restores.slice(-4)) ===
      JSON.stringify([
        "/docs/Projects/gone.meta.jsonl",
        "/docs/Projects/gone.md",
        "/docs/Projects/gone (restored).meta.jsonl",
        "/docs/Projects/gone (restored).md",
      ]),
  `${putBack.args.path} → ${collided}; ${restores.join(", ")}`,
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
  window.__setStatuses([window.__connected()]);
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
