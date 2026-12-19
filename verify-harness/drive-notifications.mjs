// Drives the Notifications list in Chromium (cloud.html boots the REAL <App/>
// over an IPC stub whose engine is scripted: `__tell` adds what this person
// was told the way a poll hears of it, and `__show` queues what a banner
// chosen on the Mac asks the window for).
//
// The walk: no bell in a folder that isn't connected; the bell and its count;
// the list, newest first, each row saying who, what, where and when; a row
// opening its document and being read from then on, with no second read of
// the list; a shared folder shown in the tree; a row whose document is not
// on this Mac yet saying so; something new arriving while the list is open;
// *Mark all as read*; the page after fifty; a list that cannot be read
// saying why above what it last read, and trying again; the list showing
// what it last read the moment it opens, then the newest page; a toast for what is new while the window is
// in front — one each, or one line for many — that opens what it is about
// and leaves on its own, and none when the window is not in front or the
// news is another workspace's; a banner chosen opening what it said and
// reading it, or the list for the one that stood for many; and *Show
// banners* in Settings.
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
const holds = (fn, timeout) => poll(fn, timeout).then(() => true, () => false);
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

const tid = (name) => page.locator(`[data-testid="${name}"]`);
const row = (path) => page.locator(`[data-tree-path="${path}"]`);
const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((k) => k.cmd === c), cmd);
const lastCall = async (cmd) => (await calls(cmd)).at(-1);
const unread = () => page.evaluate(() => window.__cloud.statuses[0].notifications.unread);
const openTabs = () =>
  page.evaluate(() => JSON.parse(localStorage.getItem("doklin:session")).sessions["/docs"].tabs.map((t) => t.path));
const tell = (rows, front = true, root = "/docs") => page.evaluate(([r, f, at]) => window.__tell(r, f, at), [rows, front, root]);
const rows = () =>
  page.locator('[data-testid="notification"]').evaluateAll((els) =>
    els.map((el) => ({
      text: el.querySelector(".notif-text").textContent,
      sub: el.querySelector(".notif-sub").textContent,
      read: el.dataset.read === "true",
      kind: el.dataset.kind,
      dot: el.querySelector(".notif-dot") !== null,
    })),
  );
const toasts = () => page.locator(".toast .toast-text").allTextContents();
const noToast = async () => {
  for (const close of await page.locator(".toast-close").all()) await close.click().catch(() => {});
  await poll(async () => (await page.locator(".toast").count()) === 0);
};
const openList = async () => {
  await tid("bell").click();
  await poll(async () => (await tid("notifications").count()) === 1);
};
const backToFiles = async () => {
  await page.locator('[title="Back to files"]').click();
  await poll(async () => (await tid("bell").count()) === 1);
};

/** A row as the engine names one (`CloudNotification`, src/cloud.ts). */
let seq = 0;
const NOW = Date.now();
const told = (over) => {
  seq += 1;
  return { id: `n-${seq}`, kind: "mention", actor: "m-carol", by: "Carol", name: null, path: null, dir: false, section: null, library: false, at: NOW - 3_600_000 + seq * 1000, read: false, ...over };
};

/* 0 — a folder that is not connected has nobody to tell it anything. */
await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html`);
await poll(async () => (await page.locator(".sidebar").count()) === 1);
await page.locator(".settings-fab").click();
await poll(async () => (await page.locator(".settings-popover").count()) === 1);
step(
  "a folder that isn't connected has no bell, and Settings no Show banners",
  (await tid("bell").count()) === 0 && (await tid("settings-banners").count()) === 0,
);

/* 1 — connected: the bell beside the workspace's name, quiet until there is
      something unread. */
await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html?sections`);
await poll(async () => (await tid("bell").count()) === 1);
const quiet = (await tid("bell-count").count()) === 0 && (await tid("bell").getAttribute("title")) === "Notifications";
// Told before this window was up, as a first poll finds them: counted, and
// said by nothing but the bell.
const old = told({ id: "n-old", actor: "m-bob", by: "Bob", text: "Bob mentioned you in “notes”", name: "notes", path: "Library/notes.md", section: "Library", at: NOW - 3 * 86_400_000, read: true });
const board = told({ kind: "shared", text: "Carol shared “Board” with you", name: "Board", path: "Shared with me/Board", dir: true, section: "Board" });
const away = told({ actor: "m-bob", by: "Bob", text: "Bob mentioned you in a document in Library", section: "Library" });
const roadmap = told({ text: "Carol mentioned you in “Roadmap”", name: "Roadmap", path: "Shared with me/Roadmap.md", section: "Roadmap" });
await page.evaluate((list) => {
  window.__told = list;
  for (const s of window.__cloud.statuses) window.__setStatuses([{ ...s, notifications: { unread: 3, latest: list[0].at } }]);
}, [roadmap, away, board, old]);
await poll(async () => (await tid("bell-count").count()) === 1);
step(
  "the bell sits beside the workspace's name, and carries how many are unread",
  quiet &&
    (await tid("bell-count").innerText()) === "3" &&
    (await tid("bell").getAttribute("title")) === "Notifications: 3 unread" &&
    (await page.locator(".sidebar-header [data-testid='bell']").count()) === 1 &&
    (await calls("cloud_notifications")).length === 0,
  `count ${await tid("bell-count").innerText()}; the count cost no request`,
);

/* 2 — the list: newest first, who and what in a sentence, where and when
      under it, a dot on what is unread. */
await openList();
await poll(async () => (await rows()).length === 4);
const listed = await rows();
step(
  "the list is in the sidebar's column, newest first: a sentence, then where and when",
  listed.map((r) => r.text).join(" | ") ===
    "Carol mentioned you in “Roadmap” | Bob mentioned you in a document in Library | Carol shared “Board” with you | Bob mentioned you in “notes”" &&
    listed[0].sub === "Roadmap · 1 h ago" &&
    listed[2].sub === "Shared with me · 1 h ago" &&
    listed[3].sub === "Library · 3 d ago" &&
    listed.map((r) => r.dot).join() === "true,true,true,false" &&
    listed.map((r) => r.kind).join() === "mention,mention,shared,mention" &&
    (await page.locator('aside[aria-label="File browser"]').count()) === 0 &&
    (await lastCall("cloud_notifications")).args.before === null,
  JSON.stringify(listed.map((r) => r.sub)),
);
step(
  "a Mac asks for its own banners by itself: the list offers nothing to allow",
  (await tid("notifications-ask").count()) === 0,
);
await page.screenshot({ path: `${SHOTS}notifications-list.png` });

/* 3 — a row opens what it is about, and is read from then on: here, on the
      domain, and in the count. The list does not read itself again for a
      mark it made. */
const readsBefore = (await calls("cloud_notifications")).length;
await page.locator('[data-testid="notification"]', { hasText: "Roadmap" }).click();
await poll(async () => (await openTabs()).includes("/docs/Shared with me/Roadmap.md"));
await poll(async () => (await unread()) === 2);
await settle();
const afterOpen = await rows();
step(
  "a row opens its document in a tab and is read: its dot goes, the count drops, the list stays",
  afterOpen[0].read &&
    !afterOpen[0].dot &&
    JSON.stringify((await lastCall("cloud_notifications_read")).args) === JSON.stringify({ root: "/docs", ids: ["n-4"] }) &&
    (await tid("notifications").count()) === 1 &&
    (await calls("cloud_notifications")).length === readsBefore,
  `read with ${JSON.stringify((await lastCall("cloud_notifications_read")).args)}; list reads ${(await calls("cloud_notifications")).length - readsBefore}`,
);

/* 4 — a shared folder is shown where it is in the tree. */
await page.locator('[data-testid="notification"]', { hasText: "Board" }).click();
await poll(async () => (await page.locator('aside[aria-label="File browser"]').count()) === 1);
await poll(async () => (await row("/docs/Shared with me/Board").count()) === 1);
await poll(async () => (await unread()) === 1);
step(
  "a shared folder's row shows the folder in the tree, selected, and the bell counts what is left",
  (await row("/docs/Shared with me/Board").evaluate((el) => el.classList.contains("is-selected") || el.closest(".is-selected") !== null || el.getAttribute("aria-selected") === "true" || el.parentElement?.getAttribute("aria-selected") === "true")) &&
    (await tid("bell-count").innerText()) === "1",
  await row("/docs/Shared with me/Board").evaluate((el) => `${el.className} / ${el.parentElement?.getAttribute("aria-selected")}`),
);

/* 5 — what a row is about may not be on this Mac yet: it says so, and is
      read all the same. */
await openList();
await poll(async () => (await rows()).length === 4);
await page.locator('[data-testid="notification"]', { hasText: "a document in Library" }).click();
await poll(async () => (await toasts()).some((t) => t.includes("isn't on this Mac yet")));
await poll(async () => (await unread()) === 0);
step(
  "a document that is not here yet says so in a sentence, and its row is read",
  (await toasts()).includes("That isn't on this Mac yet. It opens once sync has brought it.") &&
    (await rows()).every((r) => r.read) &&
    (await tid("notifications-read-all").isDisabled()),
  (await toasts()).join(" | "),
);
await noToast();

/* 6 — something new while the list is open: the status says so, and the
      list reads its newest page again. Then all of them at once. */
const before6 = (await calls("cloud_notifications")).length;
const plan = told({ text: "Carol mentioned you in “plan”", name: "plan", path: "Library/Projects/plan.md", section: "Library" });
const something = told({ actor: "m-bob", by: "Bob", kind: "shared", text: "Bob shared something with you" });
await tell([something, plan], false);
await poll(async () => (await rows()).length === 6);
const fresh = await rows();
const reread = (await calls("cloud_notifications")).length - before6;
await tid("notifications-read-all").click();
await poll(async () => (await unread()) === 0);
await poll(async () => (await rows()).every((r) => r.read));
await settle();
const rereadForMark = (await calls("cloud_notifications")).length - before6 - reread;
step(
  "news arriving while the list is open is in it at once; Mark all as read reads the lot",
  fresh[0].text === "Bob shared something with you" &&
    fresh[0].sub.startsWith("Shared with me · ") &&
    fresh[1].text === "Carol mentioned you in “plan”" &&
    fresh.filter((r) => r.dot).length === 2 &&
    reread === 1 &&
    rereadForMark === 0 &&
    (await lastCall("cloud_notifications_read")).args.ids === null &&
    (await tid("notifications-read-all").isDisabled()) &&
    (await toasts()).length === 0,
  `list reads for the news: ${reread}, for its own mark: ${rereadForMark}; no toast for a window not in front`,
);

/* 7 — fifty a page, and the page after on asking. */
await backToFiles();
await page.evaluate((now) => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    id: `m-${String(i).padStart(2, "0")}`, kind: "mention", actor: "m-carol", by: "Carol", text: `Carol mentioned you in “Note ${i}”`,
    name: `Note ${i}`, path: null, dir: false, section: "Library", at: now - i * 60_000, read: true,
  }));
  window.__told = many;
}, NOW);
await openList();
await poll(async () => (await rows()).length === 50);
const older = (await tid("notifications-older").count()) === 1;
await tid("notifications-older").click();
await poll(async () => (await rows()).length === 60);
step(
  "the list reads fifty, and Show older reads the page after from where that ended",
  older && (await lastCall("cloud_notifications")).args.before === "m-49" && (await tid("notifications-older").count()) === 0,
  `asked with before=${(await lastCall("cloud_notifications")).args.before}`,
);

/* 8 — a list that cannot be read says why, above what it last read, and
      tries again. */
await backToFiles();
await page.evaluate(() => {
  window.__notificationsError = "notes.example.com could not reach its database. Try again in a moment.";
});
await openList();
await poll(async () => (await tid("notifications-error").count()) === 1 && (await rows()).length === 50);
const said = await tid("notifications-error").innerText();
const readsBefore8 = (await calls("cloud_notifications")).length;
await page.evaluate(() => {
  window.__notificationsError = null;
});
await tid("notifications-error").locator("button").click();
await poll(async () => (await tid("notifications-error").count()) === 0);
step(
  "a list that cannot be read says why in a sentence above what it last read, and Try again reads it",
  said.startsWith("notes.example.com could not reach its database.") &&
    (await rows()).length === 50 &&
    (await calls("cloud_notifications")).length === readsBefore8 + 1,
  said,
);

/* 8b — the list shows the newest page this Mac last read the moment it
        opens, with nothing to wait for, and the newest page in its place
        once that is read. */
await backToFiles();
const since = told({ text: "Carol mentioned you in “since”", name: "since", path: "Library/since.md", section: "Library", at: NOW + 1000 });
await page.evaluate((row) => {
  window.__notificationsWait = new Promise((done) => (window.__letRead = done));
  window.__told = [row, ...window.__told];
}, since);
await openList();
await poll(async () => (await rows()).length === 50);
const heldRows = await rows();
const waited = await page.locator(".sidebar-message", { hasText: "Loading…" }).count();
await page.evaluate(() => {
  window.__notificationsWait = null;
  window.__letRead();
});
await poll(async () => (await rows())[0]?.text === since.text);
const freshRows = await rows();
step(
  "the list shows what this Mac last read the moment it opens, then the newest page in its place",
  heldRows[0].text === "Carol mentioned you in “Note 0”" &&
    waited === 0 &&
    freshRows.length === 50 &&
    freshRows[0].dot &&
    freshRows[1].text === "Carol mentioned you in “Note 0”",
  `before the read: ${heldRows[0].text}; after: ${freshRows[0].text}`,
);
await backToFiles();

/* 9 — new while this window is in front: a toast that opens what it is
      about, and leaves on its own. */
await page.evaluate(() => {
  window.__told = [];
});
const launch = told({ text: "Carol mentioned you in “other”", name: "other", path: "Library/other.md", section: "Library" });
await tell([launch], true);
await poll(async () => (await toasts()).includes("Carol mentioned you in “other”"));
const toastOpen = page.locator(".toast", { hasText: "Carol mentioned you in “other”" }).locator(".toast-btn");
const offered = await toastOpen.innerText();
await poll(async () => (await tid("bell-count").innerText()) === "1");
await toastOpen.click();
await poll(async () => (await openTabs()).includes("/docs/Library/other.md"));
await poll(async () => (await unread()) === 0);
step(
  "what is new while the window is in front is a toast; Open opens the document and reads it",
  offered === "Open" && (await lastCall("cloud_notifications_read")).args.ids[0] === launch.id && (await toasts()).length === 0,
);

/* 9b — added to a private library: Open shows its list in the tree, folded
        away or not, and its row in the list says what it is. */
const founders = page.locator('[data-testid="section-team"][data-library="Founders"]');
await founders.locator('[data-testid="section-team-toggle"]').click();
await poll(async () => (await row("/docs/Founders/cap-table.md").count()) === 0);
const added = told({ kind: "shared", text: "Carol added you to “Founders”", name: "Founders", path: "Founders", dir: true, section: "Founders", library: true });
await tell([added], true);
await poll(async () => (await toasts()).includes(added.text));
await page.locator(".toast", { hasText: added.text }).locator(".toast-btn").click();
await poll(async () => (await row("/docs/Founders/cap-table.md").count()) === 1);
await poll(async () => (await unread()) === 0);
const unfolded = (await founders.locator('[data-testid="section-team-toggle"]').getAttribute("aria-expanded")) === "true";
await openList();
const addedRow = (await rows()).find((r) => r.text === added.text);
await backToFiles();
step(
  "somebody added to a private library is told so: Open shows its list in the tree, and its row says it is a private library",
  unfolded && addedRow?.sub.startsWith("Private library · ") && addedRow.read && addedRow.kind === "shared" && (await toasts()).length === 0,
  addedRow?.sub,
);

/* 9c — a private library left with nobody, told to the superadmin: there
        is nowhere to open it, so Open shows Library's list of what was
        deleted, where it is kept and taken over. Somebody who may not take
        one over is told how long it is kept. */
await page.evaluate(() => {
  window.__cloud.unowned = [{ id: "s-dea15000", name: "Deals", by: "Carol", createdAt: Date.now() - 40 * 86_400_000, deletedAt: Date.now() - 3_600_000 }];
});
const nobody = told({ kind: "unowned", text: "“Deals” has nobody in it now: Carol was removed", name: "Deals", library: true });
await tell([nobody], true);
await poll(async () => (await toasts()).includes(nobody.text));
await page.locator(".toast", { hasText: nobody.text }).locator(".toast-btn").click();
await poll(async () => (await tid("recently-deleted").count()) === 1);
await poll(async () => (await tid("deleted-unowned").count()) === 1);
const nobodyKept = (await tid("deleted-unowned").innerText()).replace(/\s+/g, " ").trim();
await poll(async () => (await unread()) === 0);
const nobodyRead = (await lastCall("cloud_notifications_read")).args.ids[0] === nobody.id;
await backToFiles();
const setCan = (can) =>
  page.evaluate((c) => {
    window.__cloud.can = c;
    window.__setStatuses(window.__cloud.statuses.map((st) => ({ ...st, can: c })));
  }, can);
const canAll = await page.evaluate(() => window.__cloud.can);
await setCan(canAll.filter((c) => c !== "libraries.recover"));
await openList();
const nobodyRow = (await rows()).find((r) => r.text === nobody.text);
await page.locator('[data-testid="notification"]', { hasText: nobody.text }).click();
const kept = "“Deals” has nobody in it now. It is kept for 30 days, then erased.";
await poll(async () => (await toasts()).includes(kept));
const stayedInFiles = (await tid("recently-deleted").count()) === 0;
await backToFiles();
await setCan(canAll);
step(
  "a private library left with nobody opens Library's Recently deleted for the superadmin, where it is kept and taken over, and its row is read; somebody who may not take it over is told how long it is kept",
  nobodyKept.startsWith("Deals private library · nobody is in it · kept 30 more days") &&
    nobodyKept.endsWith("Take over") &&
    nobodyRead &&
    nobodyRow?.sub.startsWith("Private library · ") &&
    nobodyRow.read &&
    nobodyRow.kind === "unowned" &&
    stayedInFiles,
  `${nobodyKept} | ${nobodyRow?.sub} | ${(await toasts()).join(" | ")}`,
);
await noToast();

const fading = told({ text: "Carol mentioned you in “third”", name: "third", path: "Library/third.md", section: "Library" });
await tell([fading], true);
await poll(async () => (await toasts()).includes(fading.text));
const gone = await holds(async () => (await toasts()).length === 0, 12_000);
step(
  "a toast for a notification leaves on its own: the list keeps it",
  gone && (await unread()) === 1,
  `unread after it left: ${await unread()}`,
);

/* 10 — many at once are one line, which opens the list. None for a window
       that is not in front, or for another workspace's news. */
await tell(
  Array.from({ length: 4 }, (_, i) => told({ text: `Carol mentioned you in “Note ${i}”`, name: `Note ${i}`, section: "Library" })),
  true,
);
await poll(async () => (await toasts()).includes("4 new notifications"));
const one = (await toasts()).length === 1;
await page.locator(".toast", { hasText: "4 new notifications" }).locator(".toast-btn").click();
await poll(async () => (await tid("notifications").count()) === 1);
await poll(async () => (await rows()).length === 8);
step("more than three at once are one toast, and Show opens the list", one && (await rows()).filter((r) => r.dot).length === 5);
await backToFiles();
await tell([told({ text: "Carol mentioned you in “quiet”", name: "quiet", section: "Library" })], false);
await tell([told({ text: "Carol mentioned you in “elsewhere”", name: "elsewhere", section: "Library" })], true, "/Users/me/Doklin/Other");
await settle(400);
step(
  "no toast when the window is not in front (the Mac's banner says it), nor for another workspace's news",
  (await toasts()).length === 0,
  (await toasts()).join(" | "),
);

/* 11 — a banner chosen on the Mac: the window is asked for the
       notification it said, which opens as its row would and is read, or
       for the list (the one line for many). */
const bannered = told({ text: "Carol mentioned you in “plan”", name: "plan", path: "Library/Projects/plan.md", section: "Library" });
await tell([bannered], false);
const bannerCounted = await unread();
await page.evaluate((item) => window.__show({ path: "/docs", kind: "notification", item }), bannered);
await poll(async () => (await openTabs()).includes("/docs/Library/Projects/plan.md"));
await poll(async () => (await unread()) === bannerCounted - 1);
const bannerRead = (await lastCall("cloud_notifications_read")).args.ids[0] === bannered.id;
await page.evaluate(() => window.__show({ path: "/docs", kind: "notifications" }));
await poll(async () => (await tid("notifications").count()) === 1);
// The list reads its page as it opens: wait for the rows.
const listShown = await holds(async () => (await rows()).length > 0);
step(
  "a banner chosen opens what it said and reads it; the one for many shows the list",
  bannerRead && listShown,
  `read ${JSON.stringify((await lastCall("cloud_notifications_read")).args.ids)} for ${bannered.id}; ${(await rows()).length} rows listed`,
);
await backToFiles();

/* 12 — Show banners, in Settings: the Mac's, on until it is turned off. */
await page.locator(".settings-fab").click();
await poll(async () => (await tid("settings-banners").count()) === 1);
const wasOn = (await tid("settings-banners").getAttribute("aria-checked")) === "true";
await tid("settings-banners").click();
await poll(async () => (await tid("settings-banners").getAttribute("aria-checked")) === "false");
const turnedOff = JSON.stringify((await lastCall("cloud_set_banners")).args) === JSON.stringify({ on: false });
// Off: the engine announces nothing, and the bell still counts.
const countBefore = await unread();
await page.locator(".settings-fab").click();
await poll(async () => (await page.locator(".settings-popover").count()) === 0);
await tell([told({ text: "Carol mentioned you in “silent”", name: "silent", section: "Library" })], true);
await poll(async () => (await unread()) === countBefore + 1);
await settle(300);
const silent = (await toasts()).length === 0;
await page.locator(".settings-fab").click();
await poll(async () => (await tid("settings-banners").count()) === 1);
await tid("settings-banners").click();
await poll(async () => (await tid("settings-banners").getAttribute("aria-checked")) === "true");
step(
  "Show banners is on until turned off; off, nothing is said and the bell still counts",
  wasOn && turnedOff && silent && (await lastCall("cloud_set_banners")).args.on === true,
  `set ${JSON.stringify((await calls("cloud_set_banners")).map((c) => c.args.on))}`,
);
await page.screenshot({ path: `${SHOTS}notifications-settings.png` });

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
