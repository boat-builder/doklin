// Drives a workspace in sections in Chromium (cloud.html?sections boots the
// REAL <App/> connected to a scripted engine whose workspace has a My files
// with a folder shared from it, a folder and a document somebody else
// shared, a private library, and things in no section). What this proves:
// where a document is and who it is shared with decide who can open it, and
// every way of changing that says so first.
//
// The walk: the three lists and what is not a row in them; a private
// library, a list of its own after Library; what is shared
// marked as shared, and what nobody shared marked as not synced; what is at
// the workspace's top, in no section; Library's heading with its history and
// publishing; new notes landing in Library; a folder in Library called what
// a section is called; the top never a drop target, and a move into no
// section asking first; Copy link and Copy path; sharing a folder where it
// is, and a document; who it is shared with — adding, stopping; the Share
// button above a document; what is shared with you — copied, never moved,
// and left; deleting a share for everyone and bringing it back; a move that
// lets more people open a note asking first, and one that takes a share
// into Library; a share taken away elsewhere saying so, and one moved
// elsewhere taking its open tab with it; an owner taking down a page
// published from a section they cannot open; empty space being the list it
// is in, and each heading making in its own list; Shared with me gone while
// it holds nothing; a private library made — only where the domain's worker
// is new enough to take one — with its people added, taken out and leaving,
// renamed on its heading, deleted and restored; what is shared in one marked
// only for the people outside it; and one left with nobody taken over by the
// superadmin.
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync } from "node:fs";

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
const context = await browser.newContext({
  viewport: { width: 1400, height: 900 },
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html?sections`);

const MINE = "/docs/My files";
const SHARED = "/docs/Shared with me";
const tid = (name) => page.locator(`[data-testid="${name}"]`);
const row = (path) => page.locator(`[data-tree-path="${path}"]`);
const dialog = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`);
const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((k) => k.cmd === c), cmd);
const lastCall = async (cmd) => (await calls(cmd)).at(-1);
const versionCalls = (cmd) => page.evaluate((c) => window.__versions.calls.filter((k) => k.cmd === c), cmd);
const moves = () => page.evaluate(() => window.__moves ?? []);
const spaces = () => page.evaluate(() => window.__cloud.statuses[0].spaces);
const openTabs = () =>
  page.evaluate(() => JSON.parse(localStorage.getItem("doklin:session")).sessions["/docs"].tabs.map((t) => t.path));
const menuOn = async (locator) => {
  await locator.click({ button: "right" });
  await poll(async () => (await page.locator(".sidebar-menu-item").count()) > 0);
  return page.locator(".sidebar-menu-item").allTextContents();
};
const pick = (label) => page.locator(".sidebar-menu-item", { hasText: label }).first().click();
const closeMenu = async () => {
  await page.keyboard.press("Escape");
  await poll(async () => (await page.locator(".context-menu, .sidebar-menu").count()) === 0).catch(() => {});
};
const noToast = async () => {
  for (const close of await page.locator(".toast-close").all()) await close.click().catch(() => {});
  await poll(async () => (await page.locator(".toast").count()) === 0);
};
// A pointer drag of one tree row onto another element: the tree's own
// drag-to-move, which is built on pointer capture.
const drag = async (from, to) => {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 9, a.y + a.height / 2 + 9, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await settle(120);
  await page.mouse.up();
};
const asked = async () => {
  await poll(async () => (await tid("question-prompt").count()) === 1);
  return (await tid("question-prompt").innerText()).replace(/\n/g, " ");
};
const answer = async (yes) => {
  await tid(yes ? "question-yes" : "question-no").click();
  await poll(async () => (await tid("question-prompt").count()) === 0);
};

// A folder row's open state, and opening one (a click on its row).
const isOpen = async (path) => (await row(path).locator("xpath=..").getAttribute("aria-expanded")) === "true";
const openFolder = async (path) => {
  if (!(await isOpen(path))) await row(path).click();
  await poll(() => isOpen(path));
};

await poll(async () => (await page.locator(".sidebar").count()) === 1);
await poll(async () => (await row(`${MINE}/Finance`).count()) === 1);

/* 0 — folders start closed, and stay as they were left: the ones opened are
      kept for the workspace, and still open when the tree is drawn again
      (here: off to Search and back, which unmounts it). */
const closedAtStart =
  !(await isOpen(`${MINE}/Finance`)) &&
  !(await isOpen("/docs/Library/Projects")) &&
  (await row(`${MINE}/Finance/budget.md`).count()) === 0 &&
  (await row("/docs/Library/Projects/plan.md").count()) === 0;
await openFolder(`${MINE}/Finance`);
await openFolder("/docs/Library/Projects");
const storedTree = () => page.evaluate(() => localStorage.getItem("doklin:sidebar-tree"));
const storedOpen = await storedTree();
await page.locator(".sidebar-search").click();
await poll(async () => (await page.locator(".ws-search-input").count()) === 1);
const treeGone = (await page.locator('aside[aria-label="File browser"]').count()) === 0;
await page.locator('[title="Back to files"]').click();
await poll(async () => (await row(`${MINE}/Finance`).count()) === 1);
step(
  "folders start closed; the ones opened are kept for the workspace and are still open when the tree is drawn again",
  closedAtStart &&
    storedOpen === '{"/docs":{"open":["My files/Finance","Library/Projects"],"folded":[]}}' &&
    treeGone &&
    (await isOpen(`${MINE}/Finance`)) &&
    (await isOpen("/docs/Library/Projects")) &&
    (await row(`${MINE}/Finance/budget.md`).count()) === 1 &&
    (await row("/docs/Library/Projects/plan.md").count()) === 1,
  storedOpen,
);

/* 0b — a list's heading folds it away: its rows go, how many it holds
      shows, and it stays folded when the tree is drawn again. The headings
      pin to the top of the tree while their rows scroll under them. */
const libraryRows = await tid("section-library").locator("ul.tree > li").count();
await tid("section-library-toggle").click();
await poll(async () => (await row("/docs/Library/notes.md").count()) === 0);
const foldedCount = (await tid("section-library-count").textContent()).trim();
const foldedStored = await storedTree();
await page.locator(".sidebar-search").click();
await poll(async () => (await page.locator(".ws-search-input").count()) === 1);
await page.locator('[title="Back to files"]').click();
await poll(async () => (await row(`${MINE}/Finance`).count()) === 1);
const stillFolded =
  (await row("/docs/Library/notes.md").count()) === 0 &&
  (await tid("section-library-toggle").getAttribute("aria-expanded")) === "false";
await tid("section-library-toggle").click();
await poll(async () => (await row("/docs/Library/notes.md").count()) === 1);
const pinned = await tid("section-mine")
  .locator(".tree-section-head")
  .evaluate((el) => getComputedStyle(el).position);
step(
  "a heading folds its list away, shows how many rows it holds, and stays folded when the tree is drawn again; headings pin while scrolling",
  libraryRows > 0 &&
    foldedCount === String(libraryRows) &&
    foldedStored === '{"/docs":{"open":["My files/Finance","Library/Projects"],"folded":["library"]}}' &&
    stillFolded &&
    (await row("/docs/Library/Projects/plan.md").count()) === 1 &&
    pinned === "sticky",
  `${foldedCount} rows folded · ${pinned}`,
);

/* 1 — three lists. On disk Library, My files and Shared with me are three
      folders at the top of the workspace; here they are headings, with no
      row of their own, and nothing in the tree says "Workspace". */
const headings = [
  (await tid("section-library").locator(".sidebar-section-label").textContent()).trim(),
  (await tid("section-mine").locator(".sidebar-section-label").textContent()).trim(),
  (await tid("section-shared").locator(".sidebar-section-label").textContent()).trim(),
];
const inLibrary = await tid("section-library").locator("[data-tree-path]").evaluateAll((els) => els.map((e) => e.dataset.treePath));
const treeWords = await page.locator('aside[aria-label="File browser"] .sidebar-body').innerText();
step(
  "three lists — Library, My files, Shared with me — and the three folders behind them are headings, not rows; the tree never says Workspace, Private or Restricted",
  headings.join("|") === "Library|My files|Shared with me" &&
    (await tid("section-library-toggle").getAttribute("title")) === "Hide Library" &&
    !/workspace|private|restricted/i.test(treeWords) &&
    inLibrary.includes("/docs/Library/notes.md") &&
    inLibrary.every((p) => p.startsWith("/docs/Library/")) &&
    (await row("/docs/Library").count()) === 0 &&
    (await row(MINE).count()) === 0 &&
    (await row(SHARED).count()) === 0 &&
    (await tid("section-mine").locator(`[data-tree-path="${MINE}/journal.md"]`).count()) === 1 &&
    (await tid("section-mine").locator(`[data-tree-path="${MINE}/Finance"]`).count()) === 1 &&
    (await tid("section-shared").locator(`[data-tree-path="${SHARED}/Board"]`).count()) === 1 &&
    (await tid("section-shared").locator(`[data-tree-path="${SHARED}/Roadmap.md"]`).count()) === 1,
  headings.join(" | "),
);

/* 1b — a private library is a list of its own after Library, under its own
       name with a lock: only the people in it have it, and its heading says
       how many they are. On disk it is a folder at the workspace's top,
       beside the three; here it is that heading and no row. What is in it
       is marked neither shared nor unsynced, and the button above a note
       there says who can open it. */
const FOUNDERS = "/docs/Founders";
const founders = page.locator('[data-testid="section-team"][data-library="Founders"]');
const foundersPeople = founders.locator('[data-testid="section-team-people"]');
const foundersHead = [
  (await founders.locator(".sidebar-section-label").textContent()).trim(),
  (await foundersPeople.textContent()).trim(),
  await foundersPeople.getAttribute("title"),
  await founders.locator('[data-testid="section-team-toggle"]').getAttribute("title"),
];
const inFounders = await founders.locator("[data-tree-path]").evaluateAll((els) => els.map((e) => e.dataset.treePath).sort());
await row(`${FOUNDERS}/cap-table.md`).click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").textContent()) === "cap-table");
await poll(async () => (await tid("share-chip").count()) === 1);
const foundersChip = (await tid("share-chip").textContent()).trim();
step(
  "a private library is a list of its own after Library — its name, a lock and how many people are in it — and its folder is that heading, not a row; a note in it says who can open it, and nothing there is marked shared or not synced",
  foundersHead.join("|") === "Founders|2|A private library. 2 people are in it.|Hide Founders" &&
    (await founders.locator('[data-testid="section-lock"]').count()) === 1 &&
    (await page.locator('[data-testid="section-lock"]').count()) === 1 &&
    inFounders.join(",") === `${FOUNDERS}/Deals,${FOUNDERS}/cap-table.md` &&
    (await row(FOUNDERS).count()) === 0 &&
    foundersChip === "You and 1 other" &&
    (await founders.locator('[data-testid="tree-shared"]').count()) === 0 &&
    (await founders.locator('[data-testid="tree-nowhere"]').count()) === 0,
  `${foundersHead.join(" | ")} // ${foundersChip}`,
);

/* 2 — what is shared says so on its row, where it is: a folder this person
      shares, with how many people; what was shared with them. What sits
      under Shared with me and nobody shared goes nowhere, and says that. */
const mark = (path) => row(path).locator('[data-testid="tree-shared"]');
const financeMark = { text: (await mark(`${MINE}/Finance`).textContent()).trim(), title: await mark(`${MINE}/Finance`).getAttribute("title") };
const boardTitle = await mark(`${SHARED}/Board`).getAttribute("title");
const roadmapTitle = await mark(`${SHARED}/Roadmap.md`).getAttribute("title");
const strayMark = row(`${SHARED}/stray.md`).locator('[data-testid="tree-nowhere"]');
step(
  "what is shared is marked where it is — a folder of your own with how many people, what others shared as shared with you; a note nobody shared, under Shared with me, is marked not synced; nothing else is marked",
  financeMark.text === "1" &&
    financeMark.title === "Shared with 1 person" &&
    boardTitle === "Shared with you" &&
    roadmapTitle === "Shared with you" &&
    (await strayMark.textContent()).trim() === "not synced" &&
    (await strayMark.getAttribute("title")) === "Nobody shared this with you, so it stays on this Mac — move it into Library or My files" &&
    (await mark(`${MINE}/Work`).count()) === 0 &&
    (await mark(`${MINE}/journal.md`).count()) === 0 &&
    (await row(`${MINE}/Finance/budget.md`).locator('[data-testid="tree-nowhere"]').count()) === 0,
  `${financeMark.title} / ${boardTitle}`,
);
await page.screenshot({ path: SHOTS + "sections-01-sidebar.png" });

/* 2b — what Finder or an agent put at the workspace's top is in no section:
       listed after the lists, every row marked not synced and saying why,
       with no link, no way to share it and no Live chip. A private
       library's folder is at the top too, and is not one of them. */
const sectionOrder = await page
  .locator(".sidebar-body > .tree-section")
  .evaluateAll((els) => els.map((e) => e.dataset.testid));
const strayRows = await tid("section-strays")
  .locator("[data-tree-path]")
  .evaluateAll((els) => els.map((e) => e.dataset.treePath).sort());
const todoMark = row("/docs/todo.md").locator('[data-testid="tree-nowhere"]');
const todoMenu = await menuOn(row("/docs/todo.md"));
await closeMenu();
const scratchMenu = await menuOn(row("/docs/Scratch"));
await closeMenu();
await row("/docs/todo.md").click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").textContent()) === "todo");
const strayChips = (await tid("live-chip").count()) + (await tid("share-chip").count());
await row("/docs/Library/notes.md").click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").textContent()) === "notes");
await poll(async () => (await tid("live-chip").count()) === 1);
step(
  "in no section: what is at the workspace's top and is no private library's folder is listed after the lists, each row not synced and saying why — no Copy link, no Share…, no chips above it",
  sectionOrder.join(",") === "section-library,section-team,section-mine,section-shared,section-strays" &&
    (await tid("section-strays").locator(".sidebar-section-label").textContent()).trim() === "In no section" &&
    strayRows.join(",") === "/docs/Scratch,/docs/todo.md" &&
    (await todoMark.getAttribute("title")) === "In no section, so it stays on this Mac — move it into Library or My files" &&
    (await row("/docs/Scratch").locator('[data-testid="tree-nowhere"]').count()) === 1 &&
    !todoMenu.includes("Copy link") &&
    !todoMenu.includes("Share…") &&
    !scratchMenu.includes("Share…") &&
    strayChips === 0,
  `${strayRows.join(", ")} · ${todoMenu.join(" · ")}`,
);

/* 2c — Library's heading carries what all of Library has: its history
       (Library's own store), and publishing it. Nothing in Library is shared
       on its own: it is everyone's. */
const libraryMenu = await menuOn(tid("section-library-toggle"));
await pick("Library history");
await poll(async () => (await tid("workspace-history").count()) === 1);
const libraryHistoryRoot = (await versionCalls("versions_snapshots")).at(-1).args.root;
const libraryHistoryTitle = (await tid("workspace-history").locator(".modal-title").textContent()).trim();
await page.keyboard.press("Escape");
await poll(async () => (await tid("workspace-history").count()) === 0);
await menuOn(tid("section-library-toggle"));
await pick("Publish Library");
await poll(async () => (await dialog("Publish folder").count()) === 1);
await poll(async () => /\d/.test(await tid("folder-count").textContent()));
const libraryCount = await tid("folder-count").textContent();
await tid("folder-publish").click();
await poll(async () => (await dialog("Publish folder").count()) === 0);
const libraryPublish = (await lastCall("cloud_publish")).args;
const libraryNoteMenu = await menuOn(row("/docs/Library/notes.md"));
await closeMenu();
const libraryFolderMenu = await menuOn(row("/docs/Library/Projects"));
await closeMenu();
step(
  "Library's heading: Library history… over Library's own store, Publish Library… with its notes counted; a note or a folder in Library has no Share…",
  libraryMenu.includes("Library history…") &&
    libraryMenu.includes("Publish Library…") &&
    !libraryMenu.some((t) => /workspace/i.test(t)) &&
    libraryHistoryRoot === "/docs/Library" &&
    libraryHistoryTitle === "Library history" &&
    libraryCount.startsWith("Library — 4 notes will be public") &&
    libraryPublish.path === "/docs/Library" &&
    !libraryNoteMenu.includes("Share…") &&
    !libraryFolderMenu.includes("Share…") &&
    (await tid("share-chip").count()) === 0,
  `${libraryMenu.join(" · ")} // ${libraryCount.slice(0, 40)}`,
);
await page.evaluate(() => {
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, public: [] }]);
});

/* 2d — a new note lands in Library, whatever would have put it at the
       workspace's top: nothing selected, or a stray selected. It is made
       as Untitled and named by its title. */
const activeTab = () => page.locator(".tab.is-active .tab-label").textContent();
const docTitle = () => page.locator(".editor-pane.is-focused .doc-title textarea");
await page.locator(".sidebar-body").dispatchEvent("click");
await page.locator(".sidebar-new").click();
await poll(async () => (await tid("section-library").locator('[data-tree-path="/docs/Library/Untitled.md"]').count()) === 1);
await poll(async () => (await activeTab()) === "Untitled" && (await docTitle().evaluate((el) => el === document.activeElement)));
await page.keyboard.type("Fresh");
await page.keyboard.press("Enter");
await poll(async () => (await tid("section-library").locator('[data-tree-path="/docs/Library/Fresh.md"]').count()) === 1);
const madeInLibrary = await page.evaluate(() => window.__fs.has("/docs/Library/Fresh.md") && !window.__fs.has("/docs/Fresh.md"));
await row("/docs/todo.md").click();
await poll(async () => (await activeTab()) === "todo");
await page.locator(".sidebar-new").click();
await poll(async () => (await activeTab()) === "Untitled");
const fromStrayInLibrary = await page.evaluate(() => window.__fs.has("/docs/Library/Untitled.md") && !window.__fs.has("/docs/Untitled.md"));
step(
  "a new note with nothing selected, or with a stray at the top selected, is made in Library as Untitled, with the caret in its title; typing there names it",
  madeInLibrary && fromStrayInLibrary,
);

/* 2d′ — inside Library a folder is called what its people like: a section's
        name is its own only at the top of the workspace. */
await tid("section-library").locator('[aria-label="New folder"]').click();
await poll(async () => (await tid("section-library").locator(".tree-create-input").count()) === 1);
await tid("section-library").locator(".tree-create-input").fill("My files");
await page.keyboard.press("Enter");
await poll(async () => (await page.locator(".tree-create-input").count()) === 0);
await page.evaluate(() => {
  window.__finderDirs = ["Shared with me"];
  window.__emit("cloud-applied", { root: "/docs", paths: [] });
});
await poll(async () => (await row("/docs/Library/Shared with me").count()) === 1);
const namedLikeASection = (await row("/docs/Library/Shared with me").locator('[data-testid="tree-nowhere"]').count()) === 0;
await page.evaluate(() => {
  window.__finderDirs = [];
  window.__emit("cloud-applied", { root: "/docs", paths: [] });
});
await poll(async () => (await row("/docs/Library/Shared with me").count()) === 0);
step(
  "a folder in Library may be called what a section is called: it is made, and one that is there is an ordinary folder",
  (await page.evaluate(() => window.__dirs.has("/docs/Library/My files"))) && namedLikeASection,
);

/* 2e — nothing is dropped at the workspace's top, or straight under Shared
       with me; a note dropped into a folder in no section is asked about
       first: it would stop syncing and leave every other device. */
const movesAtTop = (await moves()).length;
await drag(row("/docs/Library/Fresh.md"), tid("section-strays").locator(".sidebar-section-label"));
await settle();
await drag(row("/docs/Library/Fresh.md"), tid("section-shared").locator(".sidebar-section-label"));
await settle();
const noDropThere = (await moves()).length === movesAtTop && (await tid("question-prompt").count()) === 0;
await drag(row("/docs/Library/Fresh.md"), row("/docs/Scratch"));
const nowhereAsk = await asked();
await answer(false);
step(
  "the top and Shared with me are never drop targets; a move into a folder in no section asks first, and Cancel moves nothing",
  noDropThere &&
    nowhereAsk.includes("Move “Fresh” to “Scratch”?") &&
    nowhereAsk.includes("Nothing there syncs: it stays on this Mac and is removed from every other device.") &&
    (await moves()).length === movesAtTop &&
    (await row("/docs/Library/Fresh.md").count()) === 1,
  nowhereAsk,
);

/* 3 — Copy link: a note in a section copies the link that opens it in
      Doklin, and says who can open it; a note in no section has none.
      Copy path: what an agent's `doklin` names it by. */
const copied = async (path, item) => {
  await menuOn(row(path));
  await pick(item);
  await poll(async () => (await page.locator(".toast").count()) === 1);
  const toast = (await page.locator(".toast").textContent()).trim();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  await noToast();
  return { toast, clip };
};
const libraryLink = await copied("/docs/Library/notes.md", "Copy link");
const financeLink = await copied(`${MINE}/Finance/budget.md`, "Copy link");
const journalLink = await copied(`${MINE}/journal.md`, "Copy link");
const roadmapLink = await copied(`${SHARED}/Roadmap.md`, "Copy link");
const foundersLink = await copied(`${FOUNDERS}/cap-table.md`, "Copy link");
const strayMenu = await menuOn(row(`${SHARED}/stray.md`));
await closeMenu();
const paths = [];
for (const p of [
  "/docs/Library/notes.md",
  `${MINE}/Finance/budget.md`,
  `${MINE}/Finance`,
  `${SHARED}/Board`,
  `${SHARED}/Roadmap.md`,
  `${FOUNDERS}/cap-table.md`,
  `${FOUNDERS}/Deals`,
]) {
  paths.push((await copied(p, "Copy path")).clip);
}
step(
  "Copy link says who can open it — everyone, the people a folder or a document is shared with, the people in a private library, only you; Copy path names it as doklin does, a private library by its name; what nobody shared has neither",
  libraryLink.toast.includes("Link copied. Everyone in Notes can open it.") &&
    financeLink.clip.includes("&s=s-finance0&") &&
    financeLink.toast.includes("Only the people “Finance” is shared with can open it.") &&
    journalLink.toast.includes("Only you can open it") &&
    roadmapLink.clip.includes("&s=s-roadmap0&") &&
    roadmapLink.toast.includes("Only the people “Roadmap” is shared with can open it.") &&
    foundersLink.clip.includes("&s=s-founders&") &&
    foundersLink.toast.includes("Only the people in “Founders” can open it.") &&
    !strayMenu.includes("Copy link") &&
    !strayMenu.includes("Copy path") &&
    paths.join("|") ===
      "Library/notes|My files/Finance/budget|My files/Finance/|Shared with me/Board/|Shared with me/Roadmap|Founders/cap-table|Founders/Deals/",
  `${paths.join(" · ")} // ${financeLink.toast} // ${foundersLink.toast}`,
);

/* 3b — a tab's right-click menu copies the same link and path as its row;
        a tab on a note nobody shared offers neither. */
await row("/docs/Library/notes.md").click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").innerText()) === "notes");
const tabCopied = async (label) => {
  await menuOn(page.locator(".tab.is-active"));
  await pick(label);
  await poll(async () => (await page.locator(".toast").count()) === 1);
  const toast = (await page.locator(".toast").textContent()).trim();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  await noToast();
  return { toast, clip };
};
const tabLink = await tabCopied("Copy link");
const tabPath = await tabCopied("Copy path");
await row(`${SHARED}/stray.md`).click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").innerText()) === "stray");
const strayTabMenu = await menuOn(page.locator(".tab.is-active"));
await closeMenu();
step(
  "a tab's menu: Copy link and Copy path as its row copies them; none on a note nobody shared",
  tabLink.clip === libraryLink.clip &&
    tabLink.toast.includes("Link copied. Everyone in Notes can open it.") &&
    tabPath.clip === "Library/notes" &&
    strayTabMenu.includes("Close") &&
    !strayTabMenu.includes("Copy link") &&
    !strayTabMenu.includes("Copy path"),
  `${tabPath.clip} // ${strayTabMenu.join(" · ")}`,
);

/* 4 — Share… on a folder in My files: it stays where it is, nobody picked
      is nothing to share, and shared it is marked where it sits. */
const workMenu = await menuOn(row(`${MINE}/Work`));
await pick("Share…");
await poll(async () => (await dialog("Share “Work”").count()) === 1);
await poll(async () => (await tid("share-people").count()) === 1);
const shareHint = (await tid("share-hint").textContent()).trim();
const nobodyPicked = await tid("share-submit").isDisabled();
await tid("share-pick-m-bob").check();
await tid("share-submit").click();
await poll(async () => (await tid("share-members").count()) === 1);
const sharedWork = (await lastCall("cloud_share")).args;
const workMembers = await tid("share-members").innerText();
step(
  "Share… on a folder of your own: it stays where it is; nothing without somebody picked; shared, the dialog lists who can open it — you, its owner, and who it is shared with",
  workMenu.includes("Share…") &&
    shareHint.includes("It stays where it is.") &&
    shareHint.includes("Shared with me") &&
    nobodyPicked &&
    sharedWork.path === `${MINE}/Work` &&
    JSON.stringify(sharedWork.members) === '["m-bob"]' &&
    (await moves()).length === movesAtTop &&
    workMembers.includes("Sherin") &&
    /owner/i.test(workMembers) &&
    workMembers.includes("Bob") &&
    (await row(`${MINE}/Work`).count()) === 1 &&
    (await mark(`${MINE}/Work`).getAttribute("title")) === "Shared with 1 person",
  `${shareHint.slice(0, 60)} // ${workMembers.replace(/\n/g, " ")}`,
);
await page.screenshot({ path: SHOTS + "sections-04-share.png" });

/* 5 — who it is shared with: one more person, and stopping with one —
      asked first, since their devices delete their copy. */
await tid("share-add-m-carol").click();
await poll(async () => (await tid("share-member-m-carol").count()) === 1);
const addedCarol = (await lastCall("cloud_share_member")).args;
await tid("share-out-m-bob").click();
await poll(async () => (await tid("share-out-yes-m-bob").count()) === 1);
const outAsk = await tid("share-member-m-bob").innerText();
await tid("share-out-yes-m-bob").click();
await poll(async () => (await tid("share-member-m-bob").count()) === 0);
const outBob = (await lastCall("cloud_share_member")).args;
const noLeaveForOwner = (await tid("share-leave").count()) === 0 && (await tid("share-delete").count()) === 1;
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Share “Work”").count()) === 0);
step(
  "the Share dialog adds a person at once, and stops sharing with one after saying their devices delete their copy; its owner has Delete it for everyone and no Leave",
  addedCarol.memberId === "m-carol" &&
    addedCarol.add === true &&
    outAsk.includes("Their devices delete their copy of it.") &&
    outBob.memberId === "m-bob" &&
    outBob.add === false &&
    noLeaveForOwner &&
    (await mark(`${MINE}/Work`).getAttribute("title")) === "Shared with 1 person",
);

/* 6 — a document is shared on its own, from its row or from the Share
      button above it, which says who can open it. */
await row(`${MINE}/plan.md`).click();
await poll(async () => (await activeTab()) === "plan");
await poll(async () => (await tid("share-chip").count()) === 1);
const chipAlone = (await tid("share-chip").textContent()).trim();
await tid("share-chip").click();
await poll(async () => (await dialog("Share “plan”").count()) === 1);
await poll(async () => (await tid("share-people").count()) === 1);
await tid("share-pick-m-bob").check();
await tid("share-pick-m-carol").check();
await tid("share-submit").click();
await poll(async () => (await tid("share-members").count()) === 1);
const sharedPlan = (await lastCall("cloud_share")).args;
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Share “plan”").count()) === 0);
const chipShared = (await tid("share-chip").textContent()).trim();
const planSpace = (await spaces()).find((sp) => sp.path === "My files/plan");
await row(`${MINE}/Finance/budget.md`).click();
await poll(async () => (await activeTab()) === "budget");
const chipInFolder = (await tid("share-chip").textContent()).trim();
await tid("share-chip").click();
await poll(async () => (await dialog("Share “budget”").count()) === 1);
const nestedHint = (await tid("share-hint").textContent()).trim();
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Share “budget”").count()) === 0);
step(
  "a document is shared on its own: the button above it says Share, then who can open it; one inside a shared folder says that folder's people can open it already",
  chipAlone === "Share" &&
    sharedPlan.path === `${MINE}/plan.md` &&
    JSON.stringify(sharedPlan.members) === '["m-bob","m-carol"]' &&
    planSpace?.kind === "document" &&
    chipShared === "You and 2 others" &&
    (await mark(`${MINE}/plan.md`).getAttribute("title")) === "Shared with 2 people" &&
    chipInFolder === "You and 1 other" &&
    nestedHint.includes("Everyone who can open “Finance” can open it already."),
  `${chipAlone} → ${chipShared} // ${chipInFolder}`,
);

/* 7 — what is shared with you sits where its owner keeps it: it is not
      dragged or cut, it is copied into your own files, and it is left —
      asked first — not deleted. */
const boardMenu = await menuOn(row(`${SHARED}/Board`));
await closeMenu();
const movesBeforeBoard = (await moves()).length;
await drag(row(`${SHARED}/Board`), tid("section-mine").locator(".sidebar-section-label"));
await settle();
const boardStayed = (await moves()).length === movesBeforeBoard && (await row(`${SHARED}/Board`).count()) === 1;
await menuOn(row(`${SHARED}/Roadmap.md`));
await pick("Copy to My files");
await poll(async () => (await row(`${MINE}/Roadmap.md`).count()) === 1);
const copiedTo = await page.evaluate(() => (window.__copies ?? []).at(-1));
await noToast();
await menuOn(row(`${SHARED}/Board`));
await pick("Leave…");
const leaveAsk = await asked();
await answer(false);
const stillThere = (await row(`${SHARED}/Board`).count()) === 1 && (await calls("cloud_share_member")).length === 2;
await menuOn(row(`${SHARED}/Board`));
await pick("Leave…");
await asked();
await answer(true);
await poll(async () => (await row(`${SHARED}/Board`).count()) === 0);
const left = (await lastCall("cloud_share_member")).args;
step(
  "what is shared with you: Share…, Copy to My files and Leave… — no Cut, no Delete, and it is not dragged away; the copy is an ordinary note of your own; leaving asks first, and then it goes quietly",
  boardMenu.includes("Share…") &&
    boardMenu.includes("Copy to My files") &&
    boardMenu.includes("Leave…") &&
    boardMenu.includes("Rename…") &&
    !boardMenu.includes("Cut") &&
    !boardMenu.includes("Delete") &&
    !boardMenu.includes("Delete for everyone…") &&
    boardStayed &&
    copiedTo.from === `${SHARED}/Roadmap.md` &&
    copiedTo.to === `${MINE}/Roadmap.md` &&
    (await mark(`${MINE}/Roadmap.md`).count()) === 0 &&
    leaveAsk.includes("Leave “Board”?") &&
    leaveAsk.includes("The others keep theirs.") &&
    stillThere &&
    left.id === "s-board000" &&
    left.memberId === "m-sherin" &&
    left.add === false &&
    (await page.locator(".toast").count()) === 0,
  `${boardMenu.join(" · ")} // ${leaveAsk}`,
);

/* 8 — deleting something you share is for everyone, and says who loses it;
      it is kept thirty days, and comes back from My files' deleted list. */
const financeMenu = await menuOn(row(`${MINE}/Finance`));
await pick("Delete for everyone…");
const deleteAsk = await asked();
await answer(true);
await poll(async () => (await row(`${MINE}/Finance`).count()) === 0);
const deleted = (await lastCall("cloud_share_delete")).args;
// The one delete with no Trash behind it offers the way back at once, and
// says nothing of it having been taken away.
await poll(async () => (await page.locator(".toast").count()) === 1);
const deletedToast = await page.locator(".toast").innerText();
const quiet = deletedToast.includes("“Finance” is deleted for everyone, and kept for 30 days.") && /Restore/.test(deletedToast);
await noToast();
await menuOn(tid("section-mine-toggle"));
await pick("Recently deleted");
await poll(async () => (await tid("recently-deleted").count()) === 1);
await poll(async () => (await tid("deleted-share").count()) === 1);
const deletedRow = await tid("deleted-share").innerText();
const deletedRoots = (await versionCalls("versions_deleted")).map((c) => c.args.root);
await tid("deleted-share-restore").click();
await poll(async () => (await tid("deleted-share").count()) === 0);
const restored = (await lastCall("cloud_share_restore")).args;
await noToast();
await page.locator('.ws-deleted [title="Back to files"]').click();
await poll(async () => (await row(`${MINE}/Finance`).count()) === 1);
step(
  "Delete for everyone… on a folder you share: asked first, naming who loses it and that it is kept 30 days; a notice offers Restore; then it is in My files' Recently deleted — with the files of the shared folders inside My files — and Restore brings it back",
  financeMenu.includes("Delete for everyone…") &&
    financeMenu.includes("Cut") &&
    financeMenu.includes("Folder history…") &&
    !financeMenu.includes("Delete") &&
    deleteAsk.includes("Delete “Finance” for everyone?") &&
    deleteAsk.includes("the other person who can open it") &&
    deleteAsk.includes("Recently deleted for 30 days") &&
    deleted.id === "s-finance0" &&
    quiet &&
    deletedRow.includes("Finance") &&
    deletedRow.includes("shared folder") &&
    deletedRoots.includes(MINE) &&
    deletedRoots.includes(`${MINE}/Work`) &&
    restored.id === "s-finance0" &&
    (await mark(`${MINE}/Finance`).getAttribute("title")) === "Shared with 1 person",
  `${deleteAsk} // ${deletedRow.replace(/\n/g, " ")}`,
);

/* 9 — a move that lets more people open a note asks first, naming them;
      one that narrows who can asks nothing. */
await openFolder(`${MINE}/Finance`);
const movesBefore = (await moves()).length;
await drag(row(`${MINE}/journal.md`), row(`${MINE}/Finance`));
const intoShareAsk = await asked();
await answer(false);
// Into a private library: the people in it gain it, and are named by it.
await drag(row(`${MINE}/journal.md`), founders.locator(".sidebar-section-label"));
const intoFoundersAsk = await asked();
await answer(false);
const cancelledMoved = (await moves()).length - movesBefore;
await drag(row(`${MINE}/journal.md`), row("/docs/Library/other.md"));
const intoLibraryAsk = await asked();
await answer(true);
await poll(async () => (await row("/docs/Library/journal.md").count()) === 1);
// Into My files: fewer people, no question.
await drag(row("/docs/Library/third.md"), tid("section-mine").locator(".sidebar-section-label"));
await poll(async () => (await row(`${MINE}/third.md`).count()) === 1);
const narrowedQuietly = (await tid("question-prompt").count()) === 0;
// Out of a shared folder into My files: fewer people too.
await drag(row(`${MINE}/Finance/budget.md`), tid("section-mine").locator(".sidebar-section-label"));
await poll(async () => (await row(`${MINE}/budget.md`).count()) === 1);
// Inside a private library the same people have it wherever it is, and out
// of one into My files fewer do: neither asks.
await openFolder(`${FOUNDERS}/Deals`);
await drag(row(`${FOUNDERS}/cap-table.md`), row(`${FOUNDERS}/Deals`));
await poll(async () => (await row(`${FOUNDERS}/Deals/cap-table.md`).count()) === 1);
await drag(row(`${FOUNDERS}/Deals/terms.md`), tid("section-mine").locator(".sidebar-section-label"));
await poll(async () => (await row(`${MINE}/terms.md`).count()) === 1);
step(
  "moving a note where more people can open it asks first, naming them — the people a folder is shared with, the people in a private library; Cancel moves nothing; narrowing who can open it asks nothing, nor does a move inside a private library",
  intoShareAsk.includes("Move “journal” to “Finance”?") &&
    intoShareAsk.includes("Both people who can open “Finance” will be able to open it.") &&
    intoFoundersAsk.includes("Move “journal” to “Founders”?") &&
    intoFoundersAsk.includes("Both people in “Founders” will be able to open it.") &&
    cancelledMoved === 0 &&
    intoLibraryAsk.includes("Move “journal” to Library?") &&
    intoLibraryAsk.includes("Everyone in Notes will be able to open it.") &&
    narrowedQuietly &&
    (await tid("question-prompt").count()) === 0,
  `${intoShareAsk} // ${intoLibraryAsk}`,
);

/* 10 — something shared moved into Library is everyone's, and stops being
       shared on its own: said first. Moved inside My files it is the same
       share, and nothing is asked. */
await page.evaluate(() => {
  (window.__madeDirs ??= []).push("/docs/My files/Archive");
  window.__sections.lists["/docs/My files/Archive"] = [];
  window.__dirs.add("/docs/My files/Archive");
  window.__emit("cloud-applied", { root: "/docs", paths: [] });
});
await poll(async () => (await row(`${MINE}/Archive`).count()) === 1);
await drag(row(`${MINE}/Work`), row(`${MINE}/Archive`));
await poll(async () => (await row(`${MINE}/Archive/Work`).count()) === 1);
const movedInside = (await tid("question-prompt").count()) === 0 && (await spaces()).some((sp) => sp.path === "My files/Archive/Work");
const stillMarked = (await mark(`${MINE}/Archive/Work`).getAttribute("title")) === "Shared with 1 person";
await drag(row(`${MINE}/Archive`), row("/docs/Library/other.md"));
const endAsk = await asked();
await answer(true);
await poll(async () => (await row(`${MINE}/Archive`).count()) === 0);
step(
  "a shared folder moved inside My files is the same share, and nothing is asked; a folder that holds one, moved into Library, says everyone can open it and that the share inside stops being shared on its own",
  movedInside &&
    stillMarked &&
    endAsk.includes("Move “Archive” to Library?") &&
    endAsk.includes("Everyone in Notes will be able to open it.") &&
    endAsk.includes("“Work” stops being shared on its own.") &&
    !(await spaces()).some((sp) => sp.name === "Work"),
  endAsk,
);

/* 11 — something shared taken away elsewhere says so and closes its tabs;
       something shared that sync moved takes its open tab with it. */
await row(`${MINE}/plan.md`).click();
await poll(async () => (await activeTab()) === "plan");
await page.evaluate(() => {
  const sec = window.__sections;
  sec.lists["/docs/My files/Archive 2"] = ["plan.md"];
  sec.lists["/docs/My files"].splice(sec.lists["/docs/My files"].indexOf("plan.md"), 1);
  window.__fs.set("/docs/My files/Archive 2/plan.md", window.__fs.get("/docs/My files/plan.md"));
  window.__fs.delete("/docs/My files/plan.md");
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, spaces: s.spaces.map((sp) => (sp.path === "My files/plan" ? { ...sp, path: "My files/Archive 2/plan" } : sp)) }]);
  window.__emit("cloud-space-moved", { root: "/docs", moves: [{ from: "My files/plan.md", to: "My files/Archive 2/plan.md", dir: false }] });
});
await poll(async () => (await openTabs()).includes(`${MINE}/Archive 2/plan.md`));
const followed = !(await openTabs()).includes(`${MINE}/plan.md`) && (await activeTab()) === "plan";
await row(`${SHARED}/Roadmap.md`).click();
await poll(async () => (await activeTab()) === "Roadmap");
await page.evaluate(() => {
  const sec = window.__sections;
  sec.lists["/docs/Shared with me"].splice(sec.lists["/docs/Shared with me"].indexOf("Roadmap.md"), 1);
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, spaces: s.spaces.filter((sp) => sp.id !== "s-roadmap0") }]);
  window.__emit("cloud-space-left", { root: "/docs", name: "Roadmap", path: "Shared with me/Roadmap", library: false });
});
await poll(async () => (await page.locator(".toast").count()) === 1);
const goneToast = (await page.locator(".toast").textContent()).trim();
await poll(async () => !(await openTabs()).includes(`${SHARED}/Roadmap.md`));
await noToast();
step(
  "a shared document that sync moved takes its open tab with it; one no longer shared with you closes its tab and says why",
  followed &&
    goneToast.includes("“Roadmap” is no longer on this Mac — it is no longer shared with you, or it was deleted.") &&
    (await row(`${SHARED}/Roadmap.md`).count()) === 0,
  goneToast,
);

/* 12 — an owner sees every public address: the pages they can open, and —
       told only what the address tells anyone — the ones they cannot, each
       of which they can take down. The home page is one of Library's. */
await page.evaluate(() => {
  const s = window.__cloud.statuses[0];
  const page = (slug, path) => ({ slug, kind: "file", path, title: null, desc: null, by: "Sherin", at: Date.now(), alive: true, root: false });
  window.__setStatuses([{ ...s, public: [page("notes", "Library/notes.md"), page("third", "My files/third.md")] }]);
});
await tid("sync-status").click();
await poll(async () => (await tid("published-pages").count()) === 1);
await tid("published-pages").click();
await poll(async () => (await tid("published-elsewhere-row").count()) === 1);
const elsewhere = await tid("published-elsewhere-row").innerText();
const elsewhereNote = await dialog("Published pages").innerText();
const homeButtons = await tid("published-home").count();
await tid("published-takedown").click();
await tid("published-takedown-yes").click();
await poll(async () => (await tid("published-elsewhere-row").count()) === 0);
step(
  "Published pages, for an owner: the ones they can open (only one in Library can be the home page), and one from somebody's My files — its title, its address, who — taken down",
  (await tid("published-row").count()) === 2 &&
    homeButtons === 1 &&
    elsewhereNote.includes("Published from somebody’s My files or something shared.") &&
    elsewhere.includes("/carols-notes") &&
    elsewhere.includes("Carol") &&
    (await lastCall("cloud_page_take_down")).args.slug === "carols-notes",
  elsewhere.replace(/\n/g, " "),
);
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Published pages").count()) === 0);

/* 13 — empty space is the list it is in. A right-click in My files' makes
       things there and offers its history; under Shared with me nothing is
       made, so there is no menu; each heading makes in its own list. */
const menuAt = async (x, y) => {
  await page.mouse.click(x, y, { button: "right" });
  await settle(150);
  const items = await page.locator(".sidebar-menu-item").allTextContents();
  if (items.length > 0) await closeMenu();
  return items;
};
const bodyBox = await page.locator(".sidebar-body").boundingBox();
const mineBox = await tid("section-mine").boundingBox();
const sharedBox = await tid("section-shared").boundingBox();
const inMine = await menuAt(bodyBox.x + 1, mineBox.y + mineBox.height - 6);
const inShared = await menuAt(bodyBox.x + 1, sharedBox.y + sharedBox.height - 6);
const sharedRowMenu = await menuOn(row(`${SHARED}/stray.md`));
await closeMenu();
await row("/docs/Library/notes.md").click();
await tid("new-mine-folder").click();
const mineFromLibrary =
  (await tid("section-mine").locator(".tree-create-input").count()) === 1 &&
  (await tid("section-library").locator(".tree-create-input").count()) === 0;
await page.keyboard.type("Ideas");
await page.keyboard.press("Enter");
await poll(async () => (await row(`${MINE}/Ideas`).count()) === 1);
// The new folder is selected, so My files' + makes a note in it.
await tid("new-mine").click();
await poll(async () => (await row(`${MINE}/Ideas/Untitled.md`).count()) === 1);
const madeDirs = await page.evaluate(() => window.__madeDirs ?? []);
step(
  "empty space is the list it is in: My files' makes things there and has My files history…; Shared with me has no menu, and a row there offers no New Document, New Folder or Paste; My files' heading makes a folder and a note in My files",
  inMine.includes("New Folder…") &&
    inMine.includes("My files history…") &&
    inMine.includes("Recently deleted…") &&
    !inMine.includes("Library history…") &&
    inShared.length === 0 &&
    !sharedRowMenu.includes("New Document") &&
    !sharedRowMenu.includes("New Folder…") &&
    !sharedRowMenu.includes("Paste") &&
    (await tid("new-mine-folder").getAttribute("title")) === "New folder in My files" &&
    mineFromLibrary &&
    madeDirs.includes(`${MINE}/Ideas`) &&
    (await tid("section-shared").locator(".sidebar-section-btn").count()) === 0,
  `${inMine.slice(0, 4).join(" · ")} // ${sharedRowMenu.join(" · ")}`,
);

/* 13b — a private library is made in as My files is: its empty space makes
        things there and has the library's own history, its heading makes a
        folder and a note in it, and a row in it is cut, renamed, deleted
        and shared like one of your own. */
const foundersBox = await founders.boundingBox();
const inTeam = await menuAt(bodyBox.x + 1, foundersBox.y + foundersBox.height - 6);
const teamRowMenu = await menuOn(row(`${FOUNDERS}/Deals`));
await closeMenu();
await row("/docs/Library/notes.md").click();
await founders.locator('[data-testid="new-team-folder"]').click();
const teamFromLibrary =
  (await founders.locator(".tree-create-input").count()) === 1 &&
  (await tid("section-library").locator(".tree-create-input").count()) === 0;
await page.keyboard.type("Board papers");
await page.keyboard.press("Enter");
await poll(async () => (await row(`${FOUNDERS}/Board papers`).count()) === 1);
await founders.locator('[data-testid="new-team"]').click();
await poll(async () => (await row(`${FOUNDERS}/Board papers/Untitled.md`).count()) === 1);
step(
  "a private library's empty space makes things in it and has its own history; its heading makes a folder and a note in it; a folder in it has Share…, Cut, Rename… and Delete",
  inTeam.includes("New Document") &&
    inTeam.includes("New Folder…") &&
    inTeam.includes("Founders history…") &&
    inTeam.includes("Recently deleted…") &&
    !inTeam.includes("Library history…") &&
    !inTeam.includes("My files history…") &&
    ["New Document", "Share…", "Cut", "Rename…", "Delete"].every((item) => teamRowMenu.includes(item)) &&
    !teamRowMenu.includes("Leave…") &&
    (await founders.locator('[data-testid="new-team-folder"]').getAttribute("title")) === "New folder in Founders" &&
    (await founders.locator('[data-testid="new-team"]').getAttribute("title")) === "New note in Founders" &&
    teamFromLibrary &&
    (await page.evaluate(() => window.__madeDirs ?? [])).includes(`${FOUNDERS}/Board papers`),
  `${inTeam.join(" · ")} // ${teamRowMenu.join(" · ")}`,
);

/* 14 — Shared with me is a list only while it holds something: with the
       last thing shared with this person gone, its heading goes too, and
       it is back with the next thing somebody shares. */
await page.evaluate(() => {
  const sec = window.__sections;
  for (const dir of Object.keys(sec.lists)) if (dir.startsWith("/docs/Shared with me/")) delete sec.lists[dir];
  sec.lists["/docs/Shared with me"] = [];
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, spaces: s.spaces.filter((sp) => !sp.path.startsWith("Shared with me/")) }]);
  window.__emit("cloud-applied", { root: "/docs", paths: ["Shared with me"] });
});
await poll(async () => (await tid("section-shared").count()) === 0);
const listsWithout = await page.locator(".sidebar-body > .tree-section").evaluateAll((els) => els.map((e) => e.dataset.testid));
const wordsWithout = await page.locator('aside[aria-label="File browser"] .sidebar-body').innerText();
await page.screenshot({ path: SHOTS + "sections-14-no-shared.png" });
await page.evaluate(() => {
  const sec = window.__sections;
  sec.lists["/docs/Shared with me/Offsite"] = ["agenda.md"];
  window.__dirs.add("/docs/Shared with me/Offsite");
  window.__fs.set("/docs/Shared with me/Offsite/agenda.md", "# Agenda\n");
  const s = window.__cloud.statuses[0];
  const offsite = { id: "s-offsite0", kind: "folder", name: "Offsite", path: "Shared with me/Offsite", by: "Carol", owner: "m-carol", parent: null, placed: false, members: [window.__cloud.people.me], agents: [], above: ["m-carol"], deletedAt: null };
  window.__setStatuses([{ ...s, spaces: [...s.spaces, offsite] }]);
  window.__emit("cloud-applied", { root: "/docs", paths: ["Shared with me/Offsite/agenda.md"] });
});
await poll(async () => (await row(`${SHARED}/Offsite`).count()) === 1);
step(
  "Shared with me is a list only while it holds something: gone with the last thing shared with you, back with the next",
  listsWithout.join(",") === "section-library,section-team,section-mine,section-strays" &&
    !wordsWithout.includes("Shared with me") &&
    (await tid("section-shared").locator(".sidebar-section-label").textContent()).trim() === "Shared with me" &&
    (await tid("section-shared").locator(`[data-tree-path="${SHARED}/Offsite"]`).count()) === 1,
  listsWithout.join(", "),
);
await page.screenshot({ path: SHOTS + "sections-13-end.png" });

/* 15 — *New private library…* is offered only where the domain's worker is
       one that turns away every iPhone too old to show a library
       (`LIBRARIES_FROM`): below it neither menu has it, and the Mac's File
       menu, which always does, says why. From there on: a name and the
       people, a name the workspace cannot give refused in a sentence, and
       the library made, in view, with a count of its people. */
const LIBRARIES_FROM = Number(
  readFileSync(new URL("../cloud-worker/src/version.ts", import.meta.url), "utf8").match(/^export const LIBRARIES_FROM = (\d+);$/m)[1],
);
const setWorker = (version) =>
  page.evaluate((v) => {
    window.__cloud.workerVersion = v;
    window.__setStatuses(window.__cloud.statuses.map((st) => ({ ...st, workerVersion: v })));
  }, version);
const workspaceMenu = async () => {
  await page.locator('[title="Workspace menu"]').click();
  await poll(async () => (await page.locator(".sidebar-menu").count()) === 1);
  return page.locator(".sidebar-menu .sidebar-menu-item").allTextContents();
};
const libraryList = (name) => page.locator(`[data-testid="section-team"][data-library="${name}"]`);
const libraryMenuOf = (name) => menuOn(libraryList(name).locator('[data-testid="section-team-toggle"]'));
const libraryDialog = tid("library-dialog");
await noToast();
await setWorker(LIBRARIES_FROM - 1);
await settle();
const oldWorkspaceMenu = await workspaceMenu();
await closeMenu();
const oldLibraryMenu = await menuOn(tid("section-library-toggle"));
await closeMenu();
await page.evaluate(() => window.__emit("menu-new-library", "main"));
await poll(async () => (await page.locator(".toast").count()) === 1);
const needsWorker = (await page.locator(".toast-text").textContent()).trim();
const noDialogYet = (await libraryDialog.count()) === 0;
await noToast();
await setWorker(LIBRARIES_FROM);
await settle();
const newLibraryMenu = await menuOn(tid("section-library-toggle"));
await closeMenu();
const newWorkspaceMenu = await workspaceMenu();
await tid("sidebar-menu-new-library").click();
await poll(async () => (await libraryDialog.count()) === 1);
const newTitle = (await libraryDialog.locator(".modal-title").textContent()).trim();
const newHint = (await tid("library-hint").textContent()).trim();
const pickable = await tid("library-people").locator(".space-person-name").allTextContents();
const emptyDisabled = await tid("library-submit").isDisabled();
await tid("library-name").fill("Library");
await tid("library-submit").click();
await poll(async () => (await tid("library-error").count()) === 1);
const reservedSaid = (await tid("library-error").textContent()).trim();
await tid("library-name").fill("founders");
await page.keyboard.press("Enter");
await poll(async () => (await tid("library-error").textContent()).includes("already"));
const takenSaid = (await tid("library-error").textContent()).trim();
await tid("library-name").fill("Legal");
await tid("library-pick-m-bob").check();
await page.screenshot({ path: SHOTS + "sections-15-new-library.png" });
await tid("library-submit").click();
await poll(async () => (await libraryDialog.count()) === 0);
await poll(async () => (await libraryList("Legal").count()) === 1);
const madeCall = (await lastCall("cloud_library_new")).args;
const legalHead = [
  (await libraryList("Legal").locator(".sidebar-section-label").textContent()).trim(),
  (await libraryList("Legal").locator('[data-testid="section-team-people"]').textContent()).trim(),
  (await libraryList("Legal").locator(".tree-section-hint").textContent()).trim(),
];
const teamsNow = await page.locator('[data-testid="section-team"]').evaluateAll((els) => els.map((e) => e.dataset.library));
step(
  "New private library… is offered only on a worker new enough to take one — below it no menu has it and the File menu says why; its dialog takes a name and the people, refuses a name in the domain's sentence, and the library is made, listed by name after Library with its people counted",
  !oldWorkspaceMenu.includes("New private library…") &&
    !oldLibraryMenu.includes("New Private Library…") &&
    needsWorker === "A private library needs a newer worker on notes.example.com. Update the worker from the sync panel, then make one." &&
    noDialogYet &&
    newLibraryMenu.includes("New Private Library…") &&
    newWorkspaceMenu.includes("New private library…") &&
    newTitle === "New private library" &&
    newHint === "Only the people you pick can open it. To everyone else it does not exist." &&
    pickable.join(",") === "Bob,Carol" &&
    emptyDisabled &&
    reservedSaid === "“Library” is a name Doklin uses itself. Give the library another name." &&
    takenSaid === "You already have a private library called “founders”. Give this one another name." &&
    madeCall.name === "Legal" &&
    madeCall.members.join(",") === "m-bob" &&
    legalHead.join("|") === "Legal|2|Only the 2 people in “Legal” can open what is put here." &&
    teamsNow.join(",") === "Founders,Legal",
  `${needsWorker} // ${reservedSaid} // ${legalHead.join(" | ")}`,
);

/* 16 — *People…* on a library's heading: who is in it, adding somebody,
       taking somebody out — asked first — and leaving it, which takes it
       off this Mac with nothing said of its going. Its last person does
       not leave: the domain says why. */
const legalMenu = await libraryMenuOf("Legal");
await pick("People…");
await poll(async () => (await libraryDialog.count()) === 1);
const peopleTitle = (await libraryDialog.locator(".modal-title").textContent()).trim();
const inLegal = async () => (await tid("library-members").locator(".space-person").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
const peopleAtFirst = [(await tid("library-count").textContent()).trim(), ...(await inLegal())];
await tid("library-add-m-carol").click();
await poll(async () => (await tid("library-count").textContent()).trim() === "3 people are in it");
const everyoneIn = (await tid("library-everyone-in").textContent()).trim();
const addedCall = (await lastCall("cloud_share_member")).args;
await tid("library-out-m-bob").click();
const libraryOutAsk = (await libraryDialog.locator(".cloud-inline-confirm").innerText()).replace(/\n/g, " ");
await page.screenshot({ path: SHOTS + "sections-16-library-people.png" });
await tid("library-out-yes-m-bob").click();
await poll(async () => (await tid("library-count").textContent()).trim() === "2 people are in it");
const outCall = (await lastCall("cloud_share_member")).args;
const headCount = (await libraryList("Legal").locator('[data-testid="section-team-people"]').textContent()).trim();
await page.keyboard.press("Escape");
await poll(async () => (await libraryDialog.count()) === 0);
// Alone in one: leaving is refused, in the domain's words, and it stays.
await menuOn(tid("section-library-toggle"));
await pick("New Private Library…");
await poll(async () => (await libraryDialog.count()) === 1);
await tid("library-name").fill("Solo");
await tid("library-submit").click();
await poll(async () => (await libraryList("Solo").count()) === 1);
await libraryMenuOf("Solo");
await pick("People…");
await poll(async () => (await tid("library-count").count()) === 1);
const soloCount = (await tid("library-count").textContent()).trim();
await tid("library-leave").click();
await poll(async () => (await tid("library-error").count()) === 1);
const lastSaid = (await tid("library-error").textContent()).trim();
const soloStays = (await libraryList("Solo").count()) === 1 && (await tid("library-leave-confirm").count()) === 0;
await page.keyboard.press("Escape");
await poll(async () => (await libraryDialog.count()) === 0);
// With others in it: asked first, then it is gone from here.
await libraryMenuOf("Legal");
await pick("People…");
await poll(async () => (await tid("library-leave").count()) === 1);
await tid("library-leave").click();
const libraryLeaveAsk = (await tid("library-leave-confirm").innerText()).replace(/\n/g, " ");
await tid("library-leave-yes").click();
await poll(async () => (await libraryList("Legal").count()) === 0);
await poll(async () => (await libraryDialog.count()) === 0);
await settle();
const leftQuietly = (await page.locator(".toast").count()) === 0;
step(
  "People… on a library's heading lists who is in it; anyone in it adds somebody and takes somebody out, asked first; leaving takes it off this Mac with nothing said; its last person is told to add somebody or delete it",
  legalMenu.includes("People…") &&
    legalMenu.includes("Rename…") &&
    legalMenu.includes("Legal history…") &&
    legalMenu.includes("Recently deleted…") &&
    legalMenu.at(-1) === "Delete library…" &&
    peopleTitle === "People in “Legal”" &&
    peopleAtFirst.join("|") === "2 people are in it|S Sherin YOU|B Bob Take out" &&
    everyoneIn === "Everyone in Notes is in it already." &&
    addedCall.memberId === "m-carol" &&
    addedCall.add === true &&
    libraryOutAsk.startsWith("Their devices delete their copy of it.") &&
    outCall.memberId === "m-bob" &&
    outCall.add === false &&
    headCount === "2" &&
    soloCount === "1 person is in it" &&
    lastSaid === "A private library always has somebody in it, so its last person cannot leave. Add somebody else first, or delete the library." &&
    soloStays &&
    libraryLeaveAsk.startsWith("It is removed from this Mac and your other devices. The others keep theirs.") &&
    leftQuietly,
  `${peopleAtFirst.join(" | ")} // ${lastSaid}`,
);

/* 16b — a workspace agent on a library: offered under its own heading,
        put on only after the dialog says everyone who uses it can read the
        library, listed with a mark and never counted as a person — so the
        library's one person is still its last and cannot leave — and taken
        out, asked first. *New private library…* offers it too, with the
        same warning once one is ticked. */
await page.evaluate(() => {
  window.__cloud.agents.list.push({
    id: "a-opsdesk0",
    name: "Ops desk",
    scopes: ["read", "comment", "edit"],
    createdAt: Date.now() - 86400000,
    lastUsedAt: null,
    memberId: null,
    machines: [],
    code: null,
  });
});
await menuOn(tid("section-library-toggle"));
await pick("New Private Library…");
await poll(async () => (await tid("library-bots").count()) === 1);
const botsOffered = (await tid("library-bots").innerText()).replace(/\s+/g, " ").trim();
const noWarningYet = (await tid("library-bot-warning").count()) === 0;
await tid("library-pick-a-opsdesk0").check();
const newWarning = (await tid("library-bot-warning").textContent()).trim();
await page.keyboard.press("Escape");
await poll(async () => (await libraryDialog.count()) === 0);
await libraryMenuOf("Solo");
await pick("People…");
await poll(async () => (await tid("library-bots-addable").count()) === 1);
await tid("library-add-a-opsdesk0").click();
const botAsk = (await tid("library-add-confirm-a-opsdesk0").innerText()).replace(/\s+/g, " ").trim();
const notYet = (await lastCall("cloud_share_member")).args.memberId !== "a-opsdesk0";
await tid("library-add-yes-a-opsdesk0").click();
await poll(async () => (await tid("library-member-a-opsdesk0").count()) === 1);
const botCall = (await lastCall("cloud_share_member")).args;
const botRow = (await tid("library-member-a-opsdesk0").innerText()).replace(/\s+/g, " ").trim();
const botNotCounted =
  (await tid("library-count").textContent()).trim() === "1 person is in it" &&
  (await libraryList("Solo").locator('[data-testid="section-team-people"]').textContent()).trim() === "1" &&
  (await tid("library-bots-addable").count()) === 0;
await tid("library-leave").click();
await poll(async () => (await tid("library-error").count()) === 1);
const stillLast = (await tid("library-error").textContent()).trim();
await tid("library-out-a-opsdesk0").click();
const botOutAsk = (await libraryDialog.locator(".cloud-inline-confirm").innerText()).replace(/\s+/g, " ").trim();
await tid("library-out-yes-a-opsdesk0").click();
await poll(async () => (await tid("library-member-a-opsdesk0").count()) === 0);
const botOutCall = (await lastCall("cloud_share_member")).args;
const offeredAgain = (await tid("library-bots-addable").count()) === 1;
await page.keyboard.press("Escape");
await poll(async () => (await libraryDialog.count()) === 0);
step(
  "A workspace agent on a library: offered under its own heading, put on only after the warning that everyone who uses it can read the library, marked and never counted as a person (its one person still cannot leave), and taken out, asked first; a new library offers it with the same warning",
  botsOffered.includes("Ops desk") &&
    /workspace agent/i.test(botsOffered) &&
    noWarningYet &&
    newWarning === "Everyone who uses Ops desk will be able to read what is in it." &&
    botAsk.startsWith("Add Ops desk to “Solo”? Everyone who uses Ops desk will be able to read what is in it.") &&
    notYet &&
    botCall.memberId === "a-opsdesk0" &&
    botCall.add === true &&
    botRow.includes("Ops desk") &&
    /workspace agent/i.test(botRow) &&
    botNotCounted &&
    stillLast === "A private library always has somebody in it, so its last person cannot leave. Add somebody else first, or delete the library." &&
    botOutAsk.startsWith("It cannot open anything in it from its next command.") &&
    botOutCall.memberId === "a-opsdesk0" &&
    botOutCall.add === false &&
    offeredAgain,
  `${botAsk} // ${botOutAsk}`,
);

/* 17 — *Rename…* on its heading: the heading is the name's input, a name
       the workspace cannot give stays open with the reason under it, and
       the library is renamed for everyone in it. Then *Delete library…*:
       asked first, kept thirty days, and back from Library's list of what
       was deleted, which counts it. */
await libraryMenuOf("Solo");
await pick("Rename…");
const renameInput = libraryList("Solo").locator(".tree-create-input");
await poll(async () => (await renameInput.count()) === 1);
const renameStarts = await renameInput.inputValue();
await renameInput.fill("Founders");
await page.keyboard.press("Enter");
await poll(async () => (await libraryList("Solo").locator(".tree-create-error").count()) === 1);
const renameRefused = (await libraryList("Solo").locator(".tree-create-error").textContent()).trim();
await renameInput.fill("Counsel");
await page.keyboard.press("Enter");
await poll(async () => (await libraryList("Counsel").count()) === 1);
const renameCall = (await lastCall("cloud_library_rename")).args;
const renamedHead = (await libraryList("Counsel").locator(".sidebar-section-label").textContent()).trim();
// Something in it, so there is something to bring back.
await libraryList("Counsel").locator('[data-testid="new-team"]').click();
await poll(async () => (await row("/docs/Counsel/Untitled.md").count()) === 1);
const binBefore = (await tid("recently-deleted-button").count()) === 0 ? "" : (await tid("recently-deleted-button").innerText()).trim();
await libraryMenuOf("Counsel");
await pick("Delete library…");
const libraryDeleteAsk = await asked();
await answer(true);
await poll(async () => (await libraryList("Counsel").count()) === 0);
await poll(async () => (await page.locator(".toast").count()) === 1);
const deletedSaid = (await page.locator(".toast-text").textContent()).trim();
await noToast();
await poll(async () => (await tid("recently-deleted-button").count()) === 1);
const binAfter = (await tid("recently-deleted-button").innerText()).trim();
await tid("recently-deleted-button").click();
await poll(async () => (await tid("recently-deleted").count()) === 1);
const goneRow = page.locator('[data-testid="deleted-share"][data-library="Counsel"]');
await poll(async () => (await goneRow.count()) === 1);
const goneWords = (await goneRow.locator(".ws-deleted-sub").textContent()).trim();
await page.screenshot({ path: SHOTS + "sections-17-deleted-library.png" });
await goneRow.locator('[data-testid="deleted-share-restore"]').click();
await poll(async () => (await page.locator(".toast").count()) === 1);
const backSaid = (await page.locator(".toast-text").textContent()).trim();
await noToast();
if ((await tid("recently-deleted").count()) === 1) await page.locator('[title="Back to files"]').click();
await poll(async () => (await libraryList("Counsel").count()) === 1);
await poll(async () => (await row("/docs/Counsel/Untitled.md").count()) === 1);
step(
  "Rename… makes a library's heading its name's input, keeps a refused name open with the reason, and renames it for everyone; Delete library… asks first, keeps it thirty days in Library's Recently deleted — which counts it — and Restore brings it back with what was in it",
  renameStarts === "Solo" &&
    renameRefused === "You already have a private library called “Founders”. Give this one another name." &&
    renameCall.name === "Counsel" &&
    renamedHead === "Counsel" &&
    libraryDeleteAsk.includes("Delete “Counsel” for everyone?") &&
    libraryDeleteAsk.includes("It stays in Recently deleted for 30 days") &&
    deletedSaid === "“Counsel” is deleted for everyone, and kept for 30 days." &&
    Number(binAfter) === Number(binBefore || "0") + 1 &&
    /^private library · deleted .+ · kept 30 more days$/.test(goneWords) &&
    backSaid === "“Counsel” is back, for everyone in it.",
  `${renameRefused} // ${libraryDeleteAsk.slice(0, 60)} // ${goneWords} // ${backSaid}`,
);

/* 18 — what is shared in a private library is marked only for the people
       outside it: shared with somebody in the library it has no mark —
       they open it anyway — and with somebody outside, the mark counts
       them and names the library. */
const dealsMark = () => row(`${FOUNDERS}/Deals`).locator('[data-testid="tree-shared"]');
await menuOn(row(`${FOUNDERS}/Deals`));
await pick("Share…");
await poll(async () => (await tid("share-dialog").count()) === 1);
const dealsHint = (await tid("share-hint").textContent()).trim();
await tid("share-pick-m-carol").check();
await tid("share-submit").click();
await poll(async () => (await tid("share-members").count()) === 1);
const sharedInside = (await spaces()).find((sp) => sp.path === "Founders/Deals");
const markInside = await dealsMark().count();
await tid("share-add-m-bob").click();
await poll(async () => (await dealsMark().count()) === 1);
const markOutside = [(await dealsMark().textContent()).trim(), await dealsMark().getAttribute("title")];
await page.keyboard.press("Escape");
await poll(async () => (await tid("share-dialog").count()) === 0);
step(
  "in a private library a share is marked only for the people outside it: none while only the library's own are on it, and counted and named once somebody else is",
  dealsHint.endsWith("Everyone in “Founders” can open it already.") &&
    sharedInside?.members.join(",") === "m-carol" &&
    markInside === 0 &&
    markOutside.join("|") === "1|Shared with 1 person outside “Founders”",
  markOutside.join(" | "),
);

/* 19 — a private library left with nobody: the superadmin is told, the
       notification leads to Library's list of what was deleted, where it
       is kept its thirty days, and Take over makes them its one person —
       it is back, with what was in it, and whom it is for next is one
       click away. */
await noToast();
await page.evaluate(() => {
  const day = 86_400_000;
  window.__cloud.unowned = [
    {
      id: "s-desk0000",
      name: "Deals desk",
      by: "m-dana",
      createdAt: Date.now() - 40 * day,
      deletedAt: Date.now() - 2 * day,
      lists: { "/docs/Deals desk": ["pipeline.md"] },
      files: [["/docs/Deals desk/pipeline.md", "# Pipeline\n"]],
    },
  ];
  window.__tell([
    {
      id: "n-desk",
      kind: "unowned",
      actor: "m-dana",
      by: "Dana",
      text: "“Deals desk” has nobody in it now: Dana was removed",
      name: "Deals desk",
      path: null,
      dir: false,
      section: null,
      library: true,
      at: Date.now(),
      read: false,
    },
  ]);
});
// Told while the window is in front: the toast that says so opens the list.
const nobodyToast = page.locator(".toast", { hasText: "“Deals desk” has nobody in it now" });
await poll(async () => (await nobodyToast.count()) === 1);
await poll(async () => (await calls("cloud_libraries_unowned")).length > 0);
await poll(async () => (await tid("recently-deleted-button").count()) === 1);
const binWithUnowned = (await tid("recently-deleted-button").innerText()).trim();
await nobodyToast.locator(".toast-btn").click();
await poll(async () => (await tid("recently-deleted").count()) === 1);
const unownedRow = page.locator('[data-testid="deleted-unowned"][data-library="Deals desk"]');
await poll(async () => (await unownedRow.count()) === 1);
await noToast();
const unownedWords = (await unownedRow.locator(".ws-deleted-sub").textContent()).trim();
const takeOverTitle = await tid("deleted-take-over").getAttribute("title");
await page.screenshot({ path: SHOTS + "sections-19-unowned.png" });
await tid("deleted-take-over").click();
await poll(async () => (await page.locator(".toast").count()) === 1);
const takenSaidToast = (await page.locator(".toast-text").textContent()).trim();
const adoptCall = (await lastCall("cloud_library_adopt")).args;
await poll(async () => (await unownedRow.count()) === 0);
await page.locator(".toast-btn", { hasText: "Add people" }).click();
await poll(async () => (await libraryDialog.count()) === 1);
const deskPeople = [(await libraryDialog.locator(".modal-title").textContent()).trim(), (await tid("library-count").textContent()).trim()];
await page.keyboard.press("Escape");
await poll(async () => (await libraryDialog.count()) === 0);
if ((await tid("recently-deleted").count()) === 1) await page.locator('[title="Back to files"]').click();
await poll(async () => (await row("/docs/Deals desk/pipeline.md").count()) === 1);
step(
  "a private library left with nobody is the superadmin's to take over: its notification opens Library's Recently deleted, where it is kept its thirty days; Take over makes them its one person, brings it back, and offers to add people",
  Number(binWithUnowned) >= 1 &&
    unownedWords === "private library · nobody is in it · kept 28 more days" &&
    takeOverTitle === "You become the one person in it, and it comes back with its history" &&
    takenSaidToast === "“Deals desk” is back, and you are the one person in it." &&
    adoptCall.id === "s-desk0000" &&
    deskPeople.join("|") === "People in “Deals desk”|1 person is in it" &&
    (await libraryList("Deals desk").count()) === 1,
  `${unownedWords} // ${takenSaidToast} // ${deskPeople.join(" | ")}`,
);
await page.screenshot({ path: SHOTS + "sections-19-end.png" });

await settle();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
