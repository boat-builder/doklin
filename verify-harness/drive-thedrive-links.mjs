// Drives *Links* in the REAL Drive view and the REAL editor
// (drive-thedrive-view.html mounts src/DriveView.tsx over a Drive held in
// memory, and behind it a note in src/Editor.tsx that links to Drive files):
// Copy link in the panel, the menu, the viewer's bar and its Versions menu;
// Copy path of a file, a folder, a share and what a filter found;
// Used in and a document opened from it; the questions before a delete and
// a replace of a file documents use; a rename's rounds; and in the note the
// chips, their cards, a click into the viewer, a link to a deleted file and
// to one that cannot be opened, a paste of a Copy link, and a file dragged
// from the Drive over the note's tab and into it. Screenshots land in
// shots/thedrive/, light and dark.
//
//   node verify-harness/drive-thedrive-links.mjs [--port 1420]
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`${BASE}${query}`);
  return { page, errors, context };
}
const shot = async (page, name) => {
  await page.waitForTimeout(260);
  await page.screenshot({ path: `${SHOTS}links-${name}.png` });
};
const text = (page, sel) => page.locator(sel).first().innerText();
const hasNote = (page, words) =>
  page.waitForFunction((w) => [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes(w)), words);
const centre = async (page, sel) => {
  const box = await page.locator(sel).first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const item = (name) => `[data-testid="drive-item-${name}"]`;
const chip = (name) => `.milkdown .drive-chip.is-first:has-text("${name}")`;
const card = ".drive-link-card:not([hidden])";
// The pointer rests on a chip, away from any card that was up.
const rest = async (page, name) => {
  await page.mouse.move(1100, 760);
  await page.waitForSelector(card, { state: "detached" });
  await page.hover(chip(name));
};
// A link as the editor writes it in a note: `&` escaped in the destination.
const written = (name, url) => `[${name}](${url.replaceAll("&", "\\&")})`;
const LINK = /^https:\/\/doklin\.cc\/open#d=boat\.example\.com&w=ws-boat01&f=d-[0-9a-f]{12}$/;

/* A worker from before the places said their paths: no path is offered. */
{
  const { page, context } = await open("?uploads=0&paths=0");
  await page.dblclick(item("Brand"));
  await page.click(item("logo.svg"), { button: "right" });
  await page.getByRole("menuitem", { name: "Copy link" }).waitFor();
  const inMenu = await page.getByRole("menuitem", { name: "Copy path" }).count();
  await page.keyboard.press("Escape");
  await page.click(item("logo.svg"));
  await page.waitForSelector('[data-testid="drive-used-none"]');
  step("no Copy path before the worker is updated", inMenu === 0 && (await page.locator('[data-testid="drive-details-copy-path"]').count()) === 0);
  await context.close();
}

for (const theme of ["light", "dark"]) {
  const tag = (n) => `${n}-${theme}`;

  /* ---------- In the Drive ---------- */
  {
    const { page, errors } = await open(`?theme=${theme}&uploads=0`);
    await page.waitForSelector(item("Brand"));
    await page.dblclick(item("Brand"));
    await page.waitForSelector(item("brand-guidelines.pdf"));

    /* Used in. */
    await page.click(item("brand-guidelines.pdf"));
    await page.waitForSelector('[data-testid="drive-used-row"]');
    const used = await text(page, '[data-testid="drive-used-in"]');
    step(`${theme}: Used in lists the documents`, (await page.locator('[data-testid="drive-used-row"]').count()) === 4 && used.includes("Launch plan") && used.includes("Library / GTM") && used.includes("Q3 review") && used.includes("Growth team"));
    await shot(page, tag("used-in"));
    await page.locator('[data-testid="drive-used-row"]').nth(1).click();
    step(`${theme}: a document opens from Used in`, await page.evaluate(() => window.__drive.openedUses.length === 1 && window.__drive.openedUses[0].path === "Library/Brand/Brand brief.md" && !window.__drive.openedUses[0].newTab));
    await page.click(item("logo.svg"));
    await page.waitForSelector('[data-testid="drive-used-none"]');
    step(`${theme}: nothing links to it`, (await text(page, '[data-testid="drive-used-none"]')) === "No document links to this file.");

    /* Copy link: the panel, a version's row, the menu. */
    await page.click('[data-testid="drive-details-copy-link"]');
    await hasNote(page, "Link copied. Paste it into a note.");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    step(`${theme}: Copy link`, LINK.test(clip) && clip.endsWith(await page.evaluate(() => window.__drive.ids.logo)), clip);
    step(`${theme}: a version's link waits for the pointer`, !(await page.locator('[data-testid="drive-version-link-3"]').isVisible()));
    await page.hover('[data-testid="drive-version-3"]');
    await page.click('[data-testid="drive-version-link-3"]');
    await page.waitForFunction(() => window.__drive.copied.length === 2);
    const pinned = await page.evaluate(() => navigator.clipboard.readText());
    step(`${theme}: a version's own link pins it`, pinned === `${clip}&v=3`, pinned);
    await page.click(item("palette.webp"), { button: "right" });
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await page.waitForFunction(() => window.__drive.copied.length === 3);
    step(`${theme}: Copy link in the menu`, (await page.evaluate(() => navigator.clipboard.readText())).endsWith(await page.evaluate(() => window.__drive.ids.palette)));

    /* Copy path: what doklin drive takes, a folder's ending in "/". */
    const copyPath = async (open) => {
      await open();
      await page.getByRole("menuitem", { name: "Copy path" }).click();
      const copied = (await hasNote(page, "Path copied: ")) && (await page.evaluate(() => navigator.clipboard.readText()));
      await hasNote(page, `Path copied: ${copied}`);
      return copied;
    };
    const pathIs = async (what, path, open) => {
      const copied = await copyPath(open);
      step(`${theme}: Copy path of ${what}`, copied === path, copied);
    };
    const menuOf = (name) => () => page.click(item(name), { button: "right" });
    const menuOfHere = async () => {
      const box = await page.locator('[data-testid="drive-body"]').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8, { button: "right" });
    };
    await pathIs("a file", "drive:Library/Brand/palette.webp", menuOf("palette.webp"));
    await page.click(item("palette.webp"), { button: "right" });
    await shot(page, tag("copy-path-menu"));
    await page.keyboard.press("Escape");
    await pathIs("a folder", "drive:Library/Brand/2026/", menuOf("2026"));
    await pathIs("the folder shown", "drive:Library/Brand/", menuOfHere);
    await page.click(item("logo.svg"));
    await page.click('[data-testid="drive-details-copy-path"]');
    await hasNote(page, "Path copied: drive:Library/Brand/logo.svg");
    step(`${theme}: Copy path in Details`, (await page.evaluate(() => navigator.clipboard.readText())) === "drive:Library/Brand/logo.svg");
    await page.locator('[data-testid="drive-details-copy-path"]').scrollIntoViewIfNeeded();
    await shot(page, tag("copy-path-details"));
    // A private library goes by what the worker calls it, and a share by where it sits.
    await page.click('[data-testid="drive-side-section-t-growth00"] button');
    await page.waitForSelector(item("q3-numbers.xlsx"));
    await pathIs("a file of a library whose name is taken twice", "drive:Growth team 2/q3-numbers.xlsx", menuOf("q3-numbers.xlsx"));
    await page.click('[data-testid="drive-side-section-p-sherin00"] button');
    await page.waitForSelector(item("pricing.pdf"));
    await pathIs("a shared file, by its owner", "drive:My files/pricing.pdf", menuOf("pricing.pdf"));
    await pathIs("a shared folder, by its owner", "drive:My files/Partner kit/", menuOf("Partner kit"));
    await page.dblclick(item("Partner kit"));
    await page.dblclick(item("Print"));
    await page.dblclick(item("Posters"));
    await pathIs("a file of a share inside a share's folder", "drive:My files/Partner kit/Print/Posters/spring.pdf", menuOf("spring.pdf"));
    step(`${theme}: the way to it names every folder`, (await text(page, ".drive-trail")).replace(/\s+/g, " ") === "My files Partner kit Print Posters");
    await page.click('[data-testid="drive-side-shared"] button');
    await page.waitForSelector(item("Board pack"));
    await pathIs("a file shared with them", "drive:Shared with me/q3-report.pdf", menuOf("q3-report.pdf"));
    await page.dblclick(item("Board pack"));
    await page.waitForSelector(item("agenda.pdf"));
    await pathIs("a file in a folder shared with them", "drive:Shared with me/Board pack/agenda.pdf", menuOf("agenda.pdf"));
    await page.click('[data-testid="drive-side-section-library"] button');
    await page.waitForSelector(item("Brand"));
    await page.fill('[data-testid="drive-filter-box"]', "palette");
    await page.waitForSelector(item("palette.webp"));
    await pathIs("a file a filter found", "drive:Library/Brand/palette.webp", menuOf("palette.webp"));
    await page.fill('[data-testid="drive-filter-box"]', "");
    await page.waitForSelector(item("Brand"));
    await page.dblclick(item("Brand"));
    await page.waitForSelector(item("brand-guidelines.pdf"));

    /* Before a delete of a file documents use. */
    await page.click(item("brand-guidelines.pdf"));
    await page.waitForSelector('[data-testid="drive-used-row"]');
    await page.click('[data-testid="drive-details-delete"]');
    await page.waitForSelector('[data-testid="drive-q-used-delete"]');
    const del = await text(page, '[data-testid="drive-q-used-delete"]');
    step(
      `${theme}: a delete of a file documents use asks`,
      (await text(page, '[data-testid="drive-q-used-delete"] h2')) === "Delete brand-guidelines.pdf?" &&
        (await text(page, '[data-testid="drive-q-used-delete"] .is-warn')) === "brand-guidelines.pdf is used in 4 documents. Their links will say it was deleted." &&
        del.includes("It stays in Recently deleted for 30 days.") &&
        /Cancel\s*Delete$/.test(del.trim()),
      del,
    );
    await shot(page, tag("q-used-delete"));
    await page.click('[data-testid="drive-q-used-delete"] >> text=Cancel');
    step(`${theme}: Cancel deletes nothing`, (await page.locator(item("brand-guidelines.pdf")).count()) === 1);
    // Several at once, from the keys.
    await page.click(item("launch-banner.png"), { modifiers: ["Meta"] });
    await page.click(item("jingle.mp3"), { modifiers: ["Meta"] });
    await page.keyboard.press("Delete");
    await page.waitForSelector('[data-testid="drive-q-used-delete"]');
    const many = await text(page, '[data-testid="drive-q-used-delete"]');
    step(`${theme}: several, some of them used`, many.includes("Delete 3 items?") && many.includes("brand-guidelines.pdf and launch-banner.png are used in documents. Their links will say they were deleted.") && many.includes("They stay in Recently deleted for 30 days."), many);
    await page.keyboard.press("Escape");
    await page.waitForSelector('[data-testid="drive-q-used-delete"]', { state: "detached" });

    /* Before a replace of a file documents use. */
    const onFile = await centre(page, item("brand-guidelines.pdf"));
    await page.evaluate(({ x, y }) => window.__drive.drop(x, y, [window.__drive.src("brand-guidelines.pdf", 8200000)]), onFile);
    await page.waitForSelector('[data-testid="drive-q-used-replace"]');
    const rep = await text(page, '[data-testid="drive-q-used-replace"]');
    step(
      `${theme}: a replace of a file documents use asks`,
      (await text(page, '[data-testid="drive-q-used-replace"] h2')) === "brand-guidelines.pdf is used in 4 documents." &&
        rep.includes("They will show your version from now on. Links pinned to a version keep theirs.") &&
        /Cancel\s*Show the documents\s*Replace$/.test(rep.trim()),
      rep,
    );
    await shot(page, tag("q-used-replace"));
    await page.click('[data-testid="drive-q-used-replace"] >> text=Show the documents');
    await page.waitForSelector('[data-testid="drive-used-in"].is-shown');
    step(`${theme}: Show the documents`, (await text(page, '[data-testid="drive-details-name"]')) === "brand-guidelines.pdf" && (await page.evaluate(() => window.__drive.jobs().length)) === 0);
    await page.evaluate(({ x, y }) => window.__drive.drop(x, y, [window.__drive.src("brand-guidelines.pdf", 8200000)]), onFile);
    await page.click('[data-testid="drive-q-used-replace"] .is-primary');
    await hasNote(page, "brand-guidelines.pdf updated to version 3");
    step(`${theme}: Replace goes on`, true);
    // A name that is taken, replaced: the same question follows the first.
    const pane = await centre(page, '[data-testid="drive-body"]');
    await page.evaluate(({ x, y }) => window.__drive.drop(x, y + 200, [window.__drive.src("launch-banner.png", 1300000)]), pane);
    await page.click('[data-testid="drive-q-exists"] .is-primary');
    await page.waitForSelector('[data-testid="drive-q-used-replace"]');
    step(`${theme}: one document`, (await text(page, '[data-testid="drive-q-used-replace"] h2')) === "launch-banner.png is used in 1 document.");
    await page.click('[data-testid="drive-q-used-replace"] >> text=Cancel');
    await page.waitForSelector('[data-testid="drive-q-used-replace"]', { state: "detached" });
    step(`${theme}: Cancel uploads nothing`, (await page.evaluate(() => window.__drive.jobs().length)) === 0 && (await page.locator('[data-testid="drive-q-exists"]').count()) === 0);

    /* A rename goes on with the links' rounds. */
    await page.click(item("brand-guidelines.pdf"));
    await page.keyboard.press("F2");
    await page.fill('[data-testid="drive-name-dialog"] input', "guidelines-2027.pdf");
    await page.keyboard.press("Enter");
    await page.waitForSelector(item("guidelines-2027.pdf"));
    await page.waitForFunction(() => window.__drive.rounds.length === 2);
    step(
      `${theme}: a rename's rounds`,
      await page.evaluate(() => {
        const [a, b] = window.__drive.rounds;
        return a.after === "r1" && b.after === "r2" && a.from === "brand-guidelines.pdf" && a.to === "guidelines-2027.pdf" && a.file === window.__drive.ids.guidelines;
      }),
    );

    /* The viewer: Copy link in the bar, a pinned one from the Versions menu, Used in in Details. */
    await page.dblclick(item("guidelines-2027.pdf"));
    await page.waitForSelector('[data-testid="dv-copy-link"]');
    const before = await page.evaluate(() => window.__drive.copied.length);
    await page.click('[data-testid="dv-copy-link"]');
    await page.waitForFunction((n) => window.__drive.copied.length === n + 1, before);
    step(`${theme}: Copy link in the viewer's bar`, LINK.test(await page.evaluate(() => navigator.clipboard.readText())) && (await text(page, '[data-testid="dv-copy-link"]')) === "Copy link");
    await page.click(".dv-version");
    await page.waitForSelector(".dv-menu-link");
    await shot(page, tag("viewer-versions"));
    await page.getByRole("menuitem", { name: "Copy a link to version 2" }).click();
    await page.waitForFunction((n) => window.__drive.copied.length === n + 2, before);
    step(`${theme}: a pinned link from the Versions menu`, (await page.evaluate(() => navigator.clipboard.readText())).endsWith("&v=2") && (await page.locator(".dv-menu").count()) === 0);
    step(`${theme}: Used in is in the viewer's Details`, (await page.locator(".dv-panel [data-testid='drive-used-row']").count()) === 4);
    await page.keyboard.press("Escape");
    step(`${theme}: the Drive, no errors`, errors.length === 0, errors.join(" | "));
    await page.close();
  }

  /* ---------- In a note ---------- */
  {
    const { page, errors } = await open(`?theme=${theme}&uploads=0&note=1`);
    await page.waitForSelector(chip("brand-guidelines.pdf"));
    await page.waitForFunction(() => document.querySelectorAll(".milkdown .drive-chip.is-gone").length === 2);
    step(`${theme}: a Drive link is a chip, a web link is not`, (await page.locator(".milkdown .drive-chip.is-first").count()) === 5 && (await page.locator('.milkdown a:has-text("example") .drive-chip').count()) === 0);
    step(`${theme}: a pinned link says its version`, (await page.locator(chip("palette.webp")).getAttribute("data-version")) === "v2");
    step(`${theme}: the note is not changed by its chips`, await page.evaluate(() => !window.__md.includes("drive-chip")));
    await shot(page, tag("chips"));

    /* The card. */
    await page.hover(chip("brand-guidelines.pdf"));
    await page.waitForSelector(card);
    const found = await text(page, card);
    step(`${theme}: the card`, found.includes("brand-guidelines.pdf") && found.includes("Version 2 · Library / Brand") && found.includes("Show in Drive") && !found.includes("A newer version exists."), found);
    step(`${theme}: the editor's own link tooltip stays away`, (await page.locator(".milkdown-link-preview[data-show='true']").count()) === 0);
    await shot(page, tag("card"));
    await rest(page, "palette.webp");
    await page.waitForFunction(() => document.querySelector(".drive-link-card:not([hidden])")?.textContent.includes("palette.webp"));
    const moved = await text(page, card);
    step(`${theme}: a pinned link whose file moved on`, moved.includes("Version 2 · Library / Brand") && moved.includes("A newer version exists.") && (await page.locator(`${card} img`).count()) === 1, moved);
    await shot(page, tag("card-pinned"));
    await rest(page, "old-");
    await page.waitForFunction(() => document.querySelector(".drive-link-card:not([hidden])")?.textContent.includes("Recently deleted"));
    const gone = await text(page, card);
    step(`${theme}: a deleted file's card`, gone.includes("old-logo.png was deleted") && gone.includes("Maya deleted it 5 minutes ago. It is in Recently deleted.") && gone.includes("Restore"), gone);
    await shot(page, tag("card-deleted"));
    await rest(page, "secret-plan.pdf");
    await page.waitForFunction(() => document.querySelector(".drive-link-card:not([hidden])")?.textContent.includes("can’t be opened"));
    step(`${theme}: one answer for what cannot be opened`, (await text(page, card)).trim() === "This file can’t be opened. It was deleted, or it isn’t shared with you.");
    await page.mouse.move(1100, 760);
    await page.waitForSelector(card, { state: "detached" }).catch(() => {});
    step(`${theme}: the card leaves with the pointer`, (await page.locator(card).count()) === 0);

    /* Show in Drive: its folder, the file selected, no viewer. */
    await page.hover(chip("brand-guidelines.pdf"));
    await page.waitForSelector(card);
    await page.click(`${card} button`);
    await page.waitForSelector(`${item("brand-guidelines.pdf")}[aria-selected="true"]`);
    step(`${theme}: Show in Drive`, (await text(page, '[data-testid="drive-here"]')) === "Brand" && (await page.locator(".dv").count()) === 0);

    /* A click opens the viewer, at the version the link pins. */
    await page.click("text=Documents");
    await page.click(chip("palette.webp"));
    await page.waitForSelector(".dv");
    await page.waitForFunction(() => document.querySelector(".dv-count")?.textContent !== "1 of 1");
    step(`${theme}: a click opens the viewer`, (await text(page, ".dv-name")) === "palette.webp" && (await text(page, ".dv-back")) === "Brand" && (await text(page, ".dv-version")).trim() === "Version 2");
    step(`${theme}: a pinned link says a newer one exists`, (await text(page, ".dv-banner")).includes("You’re looking at version 2") && (await text(page, ".dv-banner")).includes("Back to version 4"));
    await shot(page, tag("viewer-pinned"));
    await page.keyboard.press("Escape");
    await page.waitForSelector(".dv", { state: "detached" });
    step(`${theme}: Back goes to the file's folder`, (await text(page, '[data-testid="drive-here"]')) === "Brand" && (await page.locator(`${item("palette.webp")}[aria-selected="true"]`).count()) === 1);

    /* A file that cannot be opened, and one in Recently deleted. */
    await page.click("text=Documents");
    await page.click(chip("secret-plan.pdf"));
    await page.waitForSelector('[data-testid="drive-refusal"]');
    const closed = await text(page, '[data-testid="drive-refusal"]');
    step(`${theme}: a link that cannot be opened`, closed.includes("This file can’t be opened.") && closed.includes("It was deleted, or it isn’t shared with you."), closed);
    await shot(page, tag("q-cant-open"));
    await page.click('[data-testid="drive-refusal"] .is-primary');
    await page.click("text=Documents");
    await page.click(chip("old-"));
    await page.waitForSelector('[data-testid="drive-q-link-deleted"]');
    const deleted = await text(page, '[data-testid="drive-q-link-deleted"]');
    step(`${theme}: a link to a deleted file`, deleted.includes("old-logo.png was deleted") && deleted.includes("Maya deleted it 5 minutes ago. It is in Recently deleted.") && /Cancel\s*Restore$/.test(deleted.trim()), deleted);
    await shot(page, tag("q-link-deleted"));
    await page.click('[data-testid="drive-q-link-deleted"] .is-primary');
    await page.waitForSelector(".dv");
    await hasNote(page, "old-logo.png restored to Library / Brand.");
    step(`${theme}: Restore opens it`, (await text(page, ".dv-name")) === "old-logo.png");
    await page.keyboard.press("Escape");
    await page.click("text=Documents");
    await page.waitForFunction(() => document.querySelectorAll(".milkdown .drive-chip.is-gone").length === 1);
    step(`${theme}: its chip is a file again`, true);

    /* A paste of a Copy link: a named link, with its record. */
    const link = await page.evaluate(() => window.__drive.linkTo(window.__drive.ids.logo));
    await page.click(".milkdown p:last-of-type");
    await page.keyboard.press("End");
    await page.evaluate((url) => {
      const data = new DataTransfer();
      data.setData("text/plain", url);
      document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, link);
    await page.waitForSelector(chip("logo.svg"));
    await page.waitForFunction((link) => window.__md.includes(link), written("logo.svg", link));
    const md = await page.evaluate(() => window.__md);
    const logoId = await page.evaluate(() => window.__drive.ids.logo);
    step(`${theme}: a pasted Copy link is a named link`, md.includes(written("logo.svg", link)));
    step(`${theme}: with its record`, md.includes(JSON.stringify([link, logoId])), md.slice(md.lastIndexOf("<!--")));
    await shot(page, tag("pasted"));

    /* A file dragged from the Drive, over the note's tab and into the note. */
    await page.click("text=Drive");
    await page.waitForSelector(item("hero-loop.mp4"));
    const from = await centre(page, item("hero-loop.mp4"));
    const tab = await centre(page, '[data-testid="note-tab"]');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 12, { steps: 3 });
    await page.mouse.move(tab.x, tab.y, { steps: 6 });
    await page.waitForSelector(".milkdown .ProseMirror", { state: "visible" });
    step(`${theme}: resting on a tab brings its note to the front`, (await page.locator('[data-testid="drive"]').count()) === 0);
    const into = await page.locator(".milkdown p", { hasText: "Drop a file here:" }).boundingBox();
    await page.mouse.move(into.x + into.width - 4, into.y + into.height / 2, { steps: 8 });
    await page.waitForSelector(".drive-link-caret");
    step(`${theme}: the ghost says what a drop does`, (await text(page, "body > .tree-drag-ghost")) === "Drop to link hero-loop.mp4");
    await shot(page, tag("drag-into-note"));
    await page.mouse.up();
    await page.waitForSelector(chip("hero-loop.mp4"));
    const heroLink = await page.evaluate(() => window.__drive.linkTo([...document.querySelectorAll(".milkdown a")].find((a) => a.textContent === "hero-loop.mp4").getAttribute("href").match(/d-[0-9a-f]{12}/)[0]));
    await page.waitForFunction((link) => window.__md.includes(link), written("hero-loop.mp4", heroLink));
    step(`${theme}: a file dragged into a note is linked there`, (await page.locator(".drive-link-caret").count()) === 0 && (await page.locator("body > .tree-drag-ghost").count()) === 0);
    await shot(page, tag("dropped"));
    step(`${theme}: the note, no errors`, errors.length === 0, errors.join(" | "));
    await page.close();
  }
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
