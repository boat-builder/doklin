// Drives the REAL Drive view in Chromium (drive-thedrive-view.html mounts
// src/DriveView.tsx and src/DriveSidebar.tsx over a Drive held in memory): the
// places, a folder as grid and as list, the panel and its versions, Make
// current, the keys, rename, New folder, delete and Undo, a move inside a
// section and the question before one to another, files dropped on the
// folder and on a file, each of the questions an upload can stop at, the
// tray, Shared with me, sharing, Recently deleted and a restore, and a
// worker from before the Drive. Screenshots land in shots/thedrive/, light
// and dark.
//
//   node verify-harness/drive-thedrive-view.mjs [--port 1420]
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const port = process.argv.includes("--port") ? process.argv[process.argv.indexOf("--port") + 1] : "1420";
const BASE = `http://localhost:${port}/verify-harness/drive-thedrive-view.html`;
const SHOTS = new URL("./shots/thedrive/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {},
);

async function open(query = "") {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`${BASE}${query}`);
  await page.waitForSelector('[data-testid="drive-side"]');
  return { page, errors };
}
// Taken once what was just shown has settled in.
const shot = async (page, name) => {
  await page.waitForTimeout(260);
  await page.screenshot({ path: `${SHOTS}${name}.png` });
};
const text = (page, sel) => page.locator(sel).first().innerText();
const note = (page) => page.locator('[data-testid="drive-note"]').last().innerText();
const centre = async (page, sel) => {
  const box = await page.locator(sel).first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const item = (name) => `[data-testid="drive-item-${name}"]`;

for (const theme of ["light", "dark"]) {
  const { page, errors } = await open(`?theme=${theme}`);
  const tag = (n) => `${n}-${theme}`;

  /* The places, and a folder. */
  await page.waitForSelector(item("Brand"));
  step(`${theme}: Library opens with its folders`, (await page.locator('[role="option"]').count()) === 3);
  step(`${theme}: Recently deleted says its count`, (await text(page, '[data-testid="drive-side-deleted-count"]')) === "3");
  await page.dblclick(item("Brand"));
  await page.waitForSelector(item("logo.svg"));
  await page.waitForSelector(`${item("logo.svg")} img`);
  step(`${theme}: folders first, then files`, (await page.locator('[role="option"]').first().innerText()).startsWith("2026"));
  step(`${theme}: the trail`, (await text(page, ".drive-trail")).replace(/\s+/g, " ") === "Library Brand");
  step(`${theme}: an SVG is drawn from the file itself`, (await page.locator(`${item("logo.svg")} img`).getAttribute("src")).startsWith("data:image/svg"));
  step(`${theme}: the dot`, (await page.locator(`${item("logo.svg")} .drive-dot`).count()) === 1);
  step(`${theme}: the tray`, (await text(page, ".drive-tray-head")) === "Uploading 1 of 3");
  step(`${theme}: a file on its way is a tile`, (await page.locator('[data-testid="drive-arriving-intro.mov"]').count()) === 1);
  await page.waitForFunction(() => /left/.test(document.querySelector(".drive-tray")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
  await shot(page, tag("grid"));

  /* The panel. */
  await page.click(item("logo.svg"));
  await page.waitForSelector('[data-testid="drive-version-5"]');
  step(`${theme}: the panel's sentence`, /^Maya uploaded version 5 12 minutes ago\. You haven’t opened it\.$/.test(await text(page, '[data-testid="drive-details-unseen"]')));
  step(`${theme}: where and who`, (await text(page, '[data-testid="drive-details-where"]')) === "Library / Brand" && (await text(page, '[data-testid="drive-details-access"]')) === "Everyone in Boat Builder");
  step(`${theme}: nothing in Library is shared on its own`, (await page.locator('[data-testid="drive-details-share"]').count()) === 0);
  await page.waitForSelector('[data-testid="drive-used-none"]');
  const panel = await text(page, '[data-testid="drive-details"]');
  step(`${theme}: Copy link and Used in, no Comments`, panel.includes("Copy link") && panel.includes("Used in") && panel.includes("No document links to this file.") && !panel.includes("Comments"));
  await shot(page, tag("panel"));

  /* Files from another app. */
  const pane = await centre(page, '[data-testid="drive-body"]');
  await page.evaluate(({ x, y }) => window.__drive.over(x, y + 200), pane);
  await page.waitForSelector('[data-testid="drive-drop"]');
  step(`${theme}: over the folder`, (await text(page, '[data-testid="drive-drop"]')) === "Drop to upload to Brand");
  await shot(page, tag("drop-folder"));
  const onLogo = await centre(page, item("logo.svg"));
  await page.evaluate(({ x, y }) => window.__drive.over(x, y), onLogo);
  await page.waitForSelector(".drive-thumb-drop");
  step(`${theme}: over a file`, (await text(page, ".drive-thumb-drop")) === "Drop to add version 6" && (await page.locator('[data-testid="drive-drop"]').count()) === 0);
  await shot(page, tag("drop-file"));

  /* Dropped on the file: Maya's version is one this person has not opened. */
  await page.evaluate(({ x, y }) => window.__drive.drop(x, y, [window.__drive.src("logo.svg", 26000)]), onLogo);
  await page.waitForSelector('[data-testid="drive-q-unseen"]');
  const unseen = await text(page, '[data-testid="drive-q-unseen"]');
  step(`${theme}: the one real question`, unseen.includes("Maya uploaded a newer logo.svg") && unseen.includes("Version 5, 12 minutes ago. You haven’t opened it.") && unseen.includes("Maya’s, version 5") && unseen.includes("Maya’s version stays in the file’s history either way."));
  await page.waitForSelector(".drive-versus .is-yours img");
  await shot(page, tag("q-unseen"));
  await page.click('[data-testid="drive-q-unseen"] .is-primary');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("logo.svg updated to version 6")));
  step(`${theme}: Make yours the newest`, (await note(page)).includes("Show versions"));
  await page.waitForSelector('[data-testid="drive-version-6"]');
  step(`${theme}: the dot is gone`, (await page.locator(`${item("logo.svg")} .drive-dot`).count()) === 0);
  await shot(page, tag("note"));

  /* Make current. */
  await page.click('[data-testid="drive-make-current-4"]');
  await page.waitForSelector('[data-testid="drive-version-7"]');
  step(`${theme}: Make current`, (await text(page, '[data-testid="drive-version-7"]')).includes("from version 4") && (await text(page, `${item("logo.svg")}`)).includes("v7"));

  /* A name that is taken, one file and several. */
  await page.evaluate(({ x, y }) => window.__drive.drop(x, y + 200, [window.__drive.src("palette.webp", 320000)]), pane);
  await page.waitForSelector('[data-testid="drive-q-exists"]');
  step(`${theme}: a name is taken`, (await text(page, '[data-testid="drive-q-exists"] h2')) === "A file named palette.webp is already here.");
  await shot(page, tag("q-exists"));
  await page.click('[data-testid="drive-q-exists"] >> text=Keep both');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("Saved as palette 2.webp.")), null, { timeout: 15000 });
  step(`${theme}: Keep both`, true);
  await page.evaluate(({ x, y }) => window.__drive.drop(x, y + 200, ["palette.webp", "hero-loop.mp4", "jingle.mp3", "fresh.png", "new.pdf"].map((n) => window.__drive.src(n, 90000)), 1), pane);
  await page.waitForSelector('[data-testid="drive-q-several"]');
  const several = await text(page, '[data-testid="drive-q-several"]');
  step(`${theme}: several names are taken`, several.includes("3 of these 5 files are already here.") && several.includes("palette.webp, hero-loop.mp4 and jingle.mp3. The other 2 are uploading.") && several.includes("Do this for all 3"));
  step(`${theme}: folders are not taken`, (await page.locator('[data-testid="drive-note"]').allInnerTexts()).some((t) => t.includes("The Drive takes files, not folders.")));
  await shot(page, tag("q-several"));
  await page.click('[data-testid="drive-q-several"] >> text=Skip these');
  step(`${theme}: Skip these`, (await page.locator('[data-testid="drive-q-several"]').count()) === 0);

  /* The list. */
  await page.click('[aria-label="List"]');
  await page.waitForSelector('[data-testid="drive-list"]');
  step(`${theme}: the list's columns`, (await text(page, ".drive-lrow.is-head")).replace(/\s+/g, " ") === "Name Tags Version Size Updated By");
  step(`${theme}: an agent is named with its person`, (await text(page, item("launch-banner.png"))).includes("Claude, Maya’s agent"));
  await shot(page, tag("list"));
  await page.click('[aria-label="Grid"]');

  /* Keys. */
  await page.focus('[data-testid="drive-body"]');
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  step(`${theme}: arrows move the selection`, (await page.locator('[role="option"][aria-selected="true"]').getAttribute("data-testid")) === "drive-item-Logos");
  await page.keyboard.press("F2");
  await page.waitForSelector('[data-testid="drive-name-dialog"]');
  await page.keyboard.type("Marks");
  await shot(page, tag("rename"));
  await page.keyboard.press("Enter");
  await page.waitForSelector(item("Marks"));
  step(`${theme}: F2 renames`, (await page.locator(item("Logos")).count()) === 0 && (await page.locator('[data-testid^="drive-side-folder"]').allInnerTexts()).includes("Marks"));

  /* New folder; a name that is taken is said in the worker's sentence. */
  await page.click('[data-testid="drive-new-folder"]');
  await page.keyboard.type("Social");
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-testid="drive-name-dialog"] [role="alert"]');
  step(`${theme}: a taken name is the worker's sentence`, (await text(page, '[data-testid="drive-name-dialog"] [role="alert"]')) === "A file named Social is already in Library.");
  await page.fill('[data-testid="drive-name-dialog"] input', "Print");
  await page.keyboard.press("Enter");
  await page.waitForSelector(item("Print"));
  step(`${theme}: New folder`, true);

  /* A move inside the section: a file onto a folder. */
  const from = await centre(page, item("jingle.mp3"));
  const to = await centre(page, item("Print"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await shot(page, tag("moving"));
  await page.mouse.up();
  await page.waitForSelector(item("jingle.mp3"), { state: "detached" });
  step(`${theme}: dragged onto a folder`, true);

  /* A move to another section asks first. */
  const key = await centre(page, item("press-kit.zip"));
  const mine = await centre(page, '[data-testid="drive-side-section-p-sherin00"]');
  await page.mouse.move(key.x, key.y);
  await page.mouse.down();
  await page.mouse.move(key.x + 20, key.y + 10, { steps: 3 });
  await page.mouse.move(mine.x, mine.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector('[data-testid="drive-q-move"]');
  const move = await text(page, '[data-testid="drive-q-move"]');
  step(`${theme}: a move to another section asks`, move.includes("Move press-kit.zip to My files?") && move.includes("Only you will see it. Today everyone in Boat Builder can.") && move.includes("Move to My files"));
  await shot(page, tag("q-move"));
  await page.click('[data-testid="drive-q-move"] >> text=Cancel');

  /* Delete and Undo. */
  await page.click(item("icon-set.fig"));
  await page.keyboard.press("Delete");
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("icon-set.fig moved to Recently deleted.")));
  step(`${theme}: a delete asks nothing`, (await page.locator(item("icon-set.fig")).count()) === 0);
  await page.click('[data-testid="drive-note"] >> text=Undo');
  await page.waitForSelector(item("icon-set.fig"));
  step(`${theme}: Undo`, true);

  /* A folder that holds nothing. */
  await page.dblclick(item("Social"));
  await page.waitForSelector('[data-testid="drive-empty"]');
  step(`${theme}: an empty folder`, (await text(page, '[data-testid="drive-empty"]')).replace(/\s+/g, " ") === "Nothing here yet Drop files anywhere in this window, or choose Upload.");
  await shot(page, tag("empty"));

  /* The questions an upload stops at, and the refusals. */
  await page.click('[data-testid="drive-side-section-library"] button');
  await page.waitForSelector(item("Brand"));
  await page.evaluate(() => window.__drive.fail());
  await page.evaluate(({ x, y }) => window.__drive.drop(x, y, [window.__drive.src("huge.mov", 12.4e9)]), pane);
  await page.waitForSelector('[data-testid="drive-q-too-large"]', { timeout: 20000 });
  step(`${theme}: too large`, (await text(page, '[data-testid="drive-q-too-large"] h2')) === "huge.mov is too large");
  await shot(page, tag("q-too-large"));
  await page.click('[data-testid="drive-q-too-large"] >> text=OK');
  await page.evaluate(({ x, y }) => window.__drive.drop(x, y, [window.__drive.src("full.mov", 4e6)]), pane);
  await page.waitForSelector('[data-testid="drive-q-full"]', { timeout: 20000 });
  step(`${theme}: full`, (await text(page, '[data-testid="drive-q-full"]')).includes("The Drive is full") && (await text(page, '[data-testid="drive-q-full"]')).includes("Show Recently deleted"));
  await shot(page, tag("q-full"));
  await page.click('[data-testid="drive-q-full"] >> text=Show Recently deleted');

  /* Recently deleted. */
  await page.waitForSelector('[data-testid="drive-deleted"]');
  await page.waitForSelector('[data-testid="drive-gone-teaser.mp4"]');
  const gone = await text(page, '[data-testid="drive-deleted"]');
  step(`${theme}: Recently deleted's sentence`, gone.includes("Deleted files stay here for 30 days and still count toward the Drive’s limit. A folder comes back with everything it took."));
  step(`${theme}: where it was, who and when`, (await text(page, '[data-testid="drive-gone-old-logo.png"]')).replace(/\s+/g, " ").includes("Library / Brand Maya, 5 minutes ago 30 days left"));
  step(`${theme}: two days left is a warning`, (await page.locator('[data-testid="drive-gone-teaser.mp4"] .drive-warn-ink').innerText()) === "2 days left");
  await shot(page, tag("deleted"));
  await page.click('[data-testid="drive-gone-Q2 campaign"] .drive-gone-open');
  await page.waitForSelector('[data-testid="drive-gone-brief.pdf"]');
  await page.click('[data-testid="drive-gone-brief.pdf"] >> text=Restore');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("Restored brief.pdf. The rest of Q2 campaign stays in Recently deleted.")));
  step(`${theme}: a restore out of a deleted folder`, true);
  await page.click(".drive-crumb");
  await page.waitForSelector('[data-testid="drive-gone-old-logo.png"]');
  await page.click('[data-testid="drive-gone-old-logo.png"] >> text=Restore');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("old-logo.png restored to Library/Brand.")));
  step(`${theme}: a restore`, true);

  /* My files: a shared folder, a shared file, sharing. */
  await page.click('[data-testid="drive-side-section-p-sherin00"] button');
  await page.waitForSelector(item("pricing.pdf"));
  step(`${theme}: a shared folder among the folders`, (await text(page, item("Partner kit"))).includes("Shared with 2") && (await page.locator(`${item("pricing.pdf")} [aria-label="Shared"]`).count()) === 1);
  await page.click(item("pitch-deck.key"));
  await page.waitForSelector('[data-testid="drive-details-share"]');
  step(`${theme}: only you`, (await text(page, '[data-testid="drive-details-access"]')) === "Only you");
  await page.click('[data-testid="drive-details-share"]');
  await page.waitForSelector('[data-testid="drive-share-dialog"]');
  await page.click('[data-testid="drive-share-pick-u-arjun"]');
  const share = await text(page, '[data-testid="drive-share-dialog"]');
  step(`${theme}: the Share dialog`, share.includes("Share pitch-deck.key") && share.includes("It stays where it is. The people you pick find it under Shared with me in their Drive, and can open it, add versions and share it with others.") && share.includes("you · owner"));
  await shot(page, tag("share"));
  await page.click('[data-testid="drive-share-dialog"] .is-primary');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("Shared pitch-deck.key with Arjun.")));
  await page.waitForSelector(`${item("pitch-deck.key")} [aria-label="Shared"]`);
  step(`${theme}: shared`, (await text(page, '[data-testid="drive-details-access"]')) === "You and Arjun");
  await page.click(item("pricing.pdf"));
  await page.waitForSelector('[data-testid="drive-details-share"]');
  await page.click('[data-testid="drive-details-share"]');
  await page.click('[data-testid="drive-share-stop-u-maya"]');
  const stop = await text(page, '[data-testid="drive-share-stop"]');
  step(`${theme}: stopping asks`, stop.includes("Stop sharing pricing.pdf with Maya?") && stop.includes("Versions they uploaded stay in each file’s history."));
  await shot(page, tag("share-stop"));
  await page.click('[data-testid="drive-share-stop"] >> text=Cancel');
  await page.keyboard.press("Escape");

  /* A share is moved by the people of its section, never to Library. */
  await page.click(item("pricing.pdf"), { button: "right" });
  await page.click('[role="menuitem"]:has-text("Move to")');
  const targets = await page.locator(".sidebar-menu-more [role=menu] [role=menuitem], .sidebar-menu-more [role=menuitem]").allInnerTexts();
  step(`${theme}: a shared file can move, but not to Library`, targets.includes("Growth team") && !targets.includes("Library"), targets.join(" | "));
  await page.click('[role="menuitem"]:has-text("Growth team")');
  await page.waitForSelector('[data-testid="drive-q-move"]');
  await page.click('[data-testid="drive-q-move"] .is-primary');
  await page.waitForSelector(item("pricing.pdf"), { state: "detached" });
  step(`${theme}: moved, it sits in Growth team`, await page.evaluate(() => window.__drive?.shareParent?.("pricing.pdf") === "t-growth00"));

  /* A deleted share is in Recently deleted, and restored whole. */
  await page.click('[data-testid="drive-side-section-t-growth00"] button');
  await page.waitForSelector(item("pricing.pdf"));
  await page.click(item("pricing.pdf"), { button: "right" });
  await page.click('[role="menuitem"]:has-text("Delete")');
  await page.waitForSelector(item("pricing.pdf"), { state: "detached" });
  await page.click('[data-testid="drive-side-deleted"]');
  await page.waitForSelector('[data-testid="drive-gone-pricing.pdf"]');
  step(`${theme}: a deleted share is listed`, (await text(page, '[data-testid="drive-gone-pricing.pdf"]')).includes("Growth team"));
  await page.click('[data-testid="drive-gone-pricing.pdf"] >> text=Restore');
  await page.waitForSelector('[data-testid="drive-gone-pricing.pdf"]', { state: "detached" });
  step(`${theme}: restored, it leaves the list`, await page.evaluate(() => window.__drive?.shareParent?.("pricing.pdf") === "t-growth00"));
  await page.click('[data-testid="drive-side-section-p-sherin00"] button');
  await page.waitForSelector(item("Partner kit"));

  /* A shared folder is a section of its own. */
  await page.dblclick(item("Partner kit"));
  await page.waitForSelector(item("one-pager.pdf"));
  step(`${theme}: a shared folder's trail`, (await text(page, ".drive-trail")).replace(/\s+/g, " ") === "My files Partner kit");

  /* Shared with me. */
  await page.click('[data-testid="drive-side-shared"] button');
  await page.waitForSelector(item("Board pack"));
  step(`${theme}: Shared with me`, (await text(page, '[data-testid="drive-body"]')).includes("Folders and files other people shared with you. They stay where their owner keeps them.") && (await text(page, item("Board pack"))).includes("Maya shared it") && (await text(page, item("q3-report.pdf"))).includes("Arjun shared it"));
  await page.click(item("q3-report.pdf"));
  await page.waitForSelector('[data-testid="drive-details"]');
  step(`${theme}: what was shared with you is not yours to delete`, (await page.locator('[data-testid="drive-details-delete"]').count()) === 0);
  await shot(page, tag("shared"));

  /* The viewer opens on Space, and Esc returns with the file selected. */
  await page.click('[data-testid="drive-side-section-library"] button');
  await page.dblclick(item("Brand"));
  await page.click(item("launch-banner.png"));
  await page.keyboard.press(" ");
  await page.waitForSelector(".dv");
  step(`${theme}: Space opens the viewer`, true);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".dv", { state: "detached" });
  step(`${theme}: Esc returns to the folder with the file selected`, (await page.locator('[role="option"][aria-selected="true"]').getAttribute("data-testid")) === "drive-item-launch-banner.png");

  step(`${theme}: no errors on the page`, errors.length === 0, errors.slice(0, 3).join(" | "));
  await page.close();
}

/* A worker from before the Drive is asked nothing. */
{
  const { page } = await open("?old=1");
  step("an old worker: the sentence", (await text(page, '[data-testid="drive-needs-worker"]')) === "Update this workspace's worker to use the Drive." && (await page.locator('[data-testid="drive-main-needs-worker"]').count()) === 1);
  await shot(page, "needs-worker");
  await page.close();
}

/* The place a tab was last in is gone: Library, and why. */
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() =>
    sessionStorage.setItem("doklin:drive-spot", JSON.stringify({ "/Boat Builder": { at: "folder", space: "s-gone", folder: "f-gone" } })),
  );
  await page.goto(BASE);
  await page.waitForSelector(item("Brand"));
  step("a gone place: Library", (await text(page, ".drive-trail")).replace(/\s+/g, " ") === "Library");
  step("a gone place: says why", (await note(page)).includes("The folder you were in isn't there any more, or you can no longer open it, so here is Library."));
  await page.close();
}

/* A Mac's words. */
{
  const { page } = await open("?mac=1");
  await page.waitForSelector(".drive-tray");
  step("a Mac's uploads carry on", (await text(page, ".drive-tray")).includes("2 waiting. Uploads carry on if you close this window, and pick up where they stopped."));
  await page.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
