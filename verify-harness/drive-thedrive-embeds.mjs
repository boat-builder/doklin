// Drives *Files in notes* in the REAL editor (drive-thedrive-embeds.html
// mounts src/Editor.tsx on a note in Library/Marketing, over a Drive held
// in memory): a block for each way a file is shown and the card for one
// with none, chips, the Link | Preview switch both ways, a resize by the
// corner, a paste of a Copy link on an empty line and in a sentence with
// its undo, the picker from the slash menu and from the keys, an upload
// that writes the reserved link, is started over, lands, is cancelled and
// is refused, a file pasted and one dropped, and the note's markdown read
// back byte for byte. Screenshots land in shots/thedrive/, light and dark.
//
//   node verify-harness/drive-thedrive-embeds.mjs [--port 1420]
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const port = process.argv.includes("--port") ? process.argv[process.argv.indexOf("--port") + 1] : "1420";
const BASE = `http://localhost:${port}/verify-harness/drive-thedrive-embeds.html`;
const SHOTS = new URL("./shots/thedrive/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] } : {},
);

async function open(query = "") {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`${BASE}${query}`);
  await page.waitForFunction(() => window.__ready === true);
  await page.waitForSelector(".milkdown .ProseMirror");
  return { page, errors };
}
const shot = async (page, name) => {
  await page.waitForTimeout(260);
  await page.screenshot({ path: `${SHOTS}embeds-${name}.png` });
};
const PM = ".milkdown .ProseMirror";
const block = (view) => `${PM} .drive-embed[data-state="found"][data-view="${view}"]`;
const md = (page) => page.evaluate(() => window.__note.md());
// The editor writes the note a tick after a change.
const mdIs = (page, test, arg) => page.waitForFunction(test, arg, { timeout: 5000 }).then(() => true, () => false);
const has = (page, words) => mdIs(page, (w) => window.__note.md().includes(w), words);
const hasNot = (page, words) => mdIs(page, (w) => !window.__note.md().includes(w), words);
// A link as the editor writes it fresh in a note: `&` escaped in the
// destination.
const esc = (url) => url.replaceAll("&", "\\&");
const embed = (name, url, title = "") => `![${name}](${esc(url)}${title ? ` "${title}"` : ""})`;
const chipMd = (name, url) => `[${name}](${esc(url)})`;
const load = async (page, markdown) => {
  await page.evaluate((m) => window.__note.load(m), markdown);
  await page.waitForFunction((m) => window.__note.md().trim() === m.trim() || window.__md !== undefined, markdown);
  await page.waitForTimeout(300);
};
const paste = (page, text) =>
  page.evaluate((t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
// The caret on a new, empty line at the end of the note.
const emptyLine = async (page) => {
  await page.locator(`${PM} > p`).last().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
};
const picker = '[data-testid="drive-picker"]';
const undo = (page) => page.keyboard.press("ControlOrMeta+z");

for (const theme of ["light", "dark"]) {
  const tag = (n) => `${n}-${theme}`;
  const { page, errors } = await open(`?theme=${theme}`);
  const ids = await page.evaluate(() => window.__drive.ids);
  const link = (id, version = null) => page.evaluate(([i, v]) => window.__drive.linkTo(i, v), [id, version]);
  const L = {};
  for (const k of Object.keys(ids)) L[k] = await link(ids[k]);

  /* ---------- A block for each way a file is shown ---------- */
  {
    await page.waitForFunction(() => document.querySelectorAll('.drive-embed[data-state="found"]').length === 7);
    await page.waitForFunction(() => [...document.querySelectorAll(".drive-embed-img")].every((i) => i.complete && i.naturalWidth > 0) && document.querySelectorAll(".drive-embed-frame.is-waiting, .drive-embed-frame.is-thumb").length === 0);
    step(`${theme}: an image, an SVG and a preview are pictures`, (await page.locator(block("image")).count()) === 3);
    const widths = await page.evaluate(() => [...document.querySelectorAll('.drive-embed[data-view="image"] .drive-embed-frame')].map((f) => Math.round(f.getBoundingClientRect().width)));
    step(`${theme}: a picture is its own width, never wider than the column`, widths[0] === 680 && widths[1] === 512 && widths[2] === 680, widths.join(","));
    step(`${theme}: a file shown by its preview says Preview`, (await page.locator(`${block("image")} .drive-embed-tag:has-text("Preview")`).count()) === 1);
    step(`${theme}: an unseen version shows its dot`, (await page.locator(`${PM} .drive-embed-dot:not([hidden])`).count()) === 1);

    step(`${theme}: a video is a player`, (await page.locator(`${block("video")} .drive-embed-play`).count()) === 1);
    await page.locator(block("video")).scrollIntoViewIfNeeded();
    await page.click(`${block("video")} .drive-embed-play`);
    const played = await page.waitForFunction(() => { const v = document.querySelector(".drive-embed video"); return v && v.currentTime > 0; }, null, { timeout: 8000 }).then(() => true, () => false);
    step(`${theme}: a video plays in the note`, played);
    await page.evaluate(() => document.querySelector(".drive-embed video")?.pause());

    step(`${theme}: audio is a row`, (await page.locator(`${block("audio")} .drive-embed-audio`).count()) === 1 && (await page.locator(`${block("audio")} .drive-embed-aname`).innerText()) === "jingle.wav");
    await page.click(`${block("audio")} .drive-embed-aplay`);
    const heard = await page.waitForFunction(() => { const a = document.querySelector(".drive-embed audio"); return a && a.currentTime > 0; }, null, { timeout: 8000 }).then(() => true, () => false);
    step(`${theme}: audio plays in the note`, heard);
    await page.evaluate(() => document.querySelector(".drive-embed audio")?.pause());

    await page.locator(block("pdf")).scrollIntoViewIfNeeded();
    const pageOne = await page.waitForFunction(() => document.querySelector(".drive-embed-pageof")?.textContent === "Page 1 of 6" && document.querySelector(".drive-embed-sheet canvas")?.width > 0, null, { timeout: 15000 }).then(() => true, () => false);
    step(`${theme}: a PDF is one page of it`, pageOne, await page.locator(".drive-embed-pageof").innerText().catch(() => "none"));
    await page.locator(`${block("pdf")} .drive-embed-pages button`).last().click();
    const pageTwo = await page.waitForFunction(() => document.querySelector(".drive-embed-pageof")?.textContent === "Page 2 of 6").then(() => true, () => false);
    step(`${theme}: › turns the page`, pageTwo);
    await shot(page, tag("pdf"));
    await page.click(`${block("pdf")} .drive-embed-sheet`);
    const shown = await page.evaluate(() => window.__drive.shown.at(-1));
    step(`${theme}: a PDF page opens the viewer at that page`, shown?.file === ids.guide && shown.how === "viewer" && shown.page === 2, JSON.stringify(shown));

    const card = await page.locator(`${block("card")} .drive-embed-card`).innerText();
    step(`${theme}: a file with no view is a card`, card.includes("icon-set.fig") && card.includes("v7") && card.includes("Maya"), card.replace(/\n/g, " | "));
    step(`${theme}: a link in a sentence is a chip, with ! or without`, (await page.locator(`${PM} .drive-chip.is-first`).count()) === 2 && (await page.locator(`${PM} p .drive-embed`).count()) === 0);

    const all = await page.evaluate(() => window.__note.every());
    // Nobody edited it: the editor writes it as it was read (src/asWritten.ts).
    const written = `${all.trimEnd()}\n`;
    step(`${theme}: the note reads back as the editor writes it`, (await md(page)) === written);
    const records = await page.evaluate(() => window.__note.records().map((r) => r.id ?? r.file ?? JSON.stringify(r)).length);
    step(`${theme}: each file in the note has its record`, records >= 7, String(records));
    await load(page, written);
    const back = await page.waitForFunction(() => document.querySelectorAll('.drive-embed[data-state="found"]').length === 7, null, { timeout: 8000 }).then(() => true, () => false);
    if (!back) console.log(await page.evaluate(() => [...document.querySelectorAll(".drive-embed")].map((e) => e.dataset.state + ":" + e.dataset.view).join(" ") + " // " + document.querySelector(".milkdown .ProseMirror")?.innerText.slice(0, 300)), errors);
    step(`${theme}: loaded and saved, embeds and chips are byte for byte`, (await md(page)) === written);
    await page.evaluate(() => document.querySelector(".editor-area, .editor-wrap")?.scrollTo?.(0, 0));
    await page.locator(`${PM} h1`).scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll(".drive-embed-img")].every((i) => i.complete && i.naturalWidth > 0));
    await shot(page, tag("views"));
  }

  /* ---------- The bar, and Link | Preview ---------- */
  {
    const note = `The header:\n\n${embed("launch-banner.png", L.banner)}\n\nThe icons:\n\n${embed("icon-set.fig", L.icons)}\n\nEnd\n`;
    await load(page, note);
    await page.waitForSelector(block("image"));
    await page.waitForSelector(block("card"));
    await page.hover(`${block("image")} .drive-embed-frame`);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.drive-embed[data-view="image"] .drive-embed-bar')).opacity === "1");
    const bar = await page.locator(`${block("image")} .drive-embed-bar`).innerText();
    step(`${theme}: the bar says the version and where the file is`, bar.includes("v1") && bar.includes("Library / Brand") && bar.includes("Open in viewer") && bar.includes("Copy link") && bar.includes("Show in Drive"), bar.replace(/\n/g, " | "));
    const seg = await page.locator(`${block("image")} .drive-embed-seg button`).allInnerTexts();
    step(`${theme}: a picture's switch is Link | Preview`, seg.join("|") === "Link|Preview");
    await shot(page, tag("bar"));

    await page.click(`${block("image")} .drive-embed-bar button:has-text("Copy link")`);
    await page.waitForSelector(".drive-embed-toast");
    step(`${theme}: Copy link copies the block's link`, (await page.evaluate(() => navigator.clipboard.readText())) === L.banner);
    await page.click(`${block("image")} .drive-embed-bar button:has-text("Show in Drive")`);
    step(`${theme}: Show in Drive`, (await page.evaluate(() => window.__drive.shown.at(-1).how)) === "folder");
    await page.click(`${block("image")} .drive-embed-bar button:has-text("Open in viewer")`);
    step(`${theme}: Open in viewer`, (await page.evaluate(() => window.__drive.shown.at(-1).how)) === "viewer");

    await page.click(`${block("image")} .drive-embed-seg button:has-text("Link")`);
    const asLink = await has(page, `\n\n${chipMd("launch-banner.png", L.banner)}\n\n`);
    step(`${theme}: Link removes the ! and leaves a chip`, asLink && (await page.locator(block("image")).count()) === 0 && (await page.locator(`${PM} .drive-chip.is-first:has-text("launch-banner.png")`).count()) === 1);

    await page.mouse.move(1200, 880);
    await page.hover(`${PM} .drive-chip.is-first:has-text("launch-banner.png")`);
    await page.waitForSelector(".drive-link-card:not([hidden]) .drive-embed-seg");
    await shot(page, tag("chip-card"));
    await page.click('.drive-link-card:not([hidden]) .drive-embed-seg button:has-text("Preview")');
    await page.waitForSelector(block("image"));
    step(`${theme}: Preview writes the ! back, the note as it was`, (await mdIs(page, (m) => window.__note.md() === m, note)) === true, JSON.stringify(await md(page)).slice(0, 200));

    await page.mouse.move(1200, 880);
    await page.hover(`${block("card")} .drive-embed-card`);
    const cardSeg = await page.locator(`${block("card")} .drive-embed-seg button`).allInnerTexts();
    step(`${theme}: a card's switch is Link | Card`, cardSeg.join("|") === "Link|Card");

    /* A resize by the corner writes the ratio in the title. */
    await page.mouse.move(1200, 880);
    await page.hover(`${block("image")} .drive-embed-frame`);
    const grip = await page.locator(`${block("image")} .drive-embed-grip`).boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 340, grip.y - 100, { steps: 6 });
    await page.mouse.up();
    const resized = note.replace(embed("launch-banner.png", L.banner), embed("launch-banner.png", L.banner, "0.50"));
    step(`${theme}: the corner writes the ratio in the title`, await mdIs(page, (m) => window.__note.md() === m, resized), (await md(page)).split("\n")[2]);
    await load(page, resized);
    await page.waitForSelector(block("image"));
    await page.waitForFunction(() => Math.round(document.querySelector('.drive-embed[data-view="image"] .drive-embed-frame').getBoundingClientRect().width) === 340);
    step(`${theme}: a resized embed is byte for byte after load and save, and half as wide`, (await md(page)) === resized);
    await shot(page, tag("resized"));
  }

  /* ---------- Versions and what is gone ---------- */
  {
    const pinned = await link(ids.palette, 2);
    await load(page, `Pinned:\n\n${embed("palette.webp", pinned)}\n\nGone:\n\n${embed("old-logo.png", L.old)}\n\nNot there:\n\n${embed("secret.pdf", L.banner.replace(ids.banner, "d-00000000beef"))}\n`);
    await page.waitForSelector(block("image"));
    step(`${theme}: a pinned embed says its version`, (await page.locator(`${block("image")} .drive-embed-tag`).first().innerText()).includes("2"));
    await page.hover(`${block("image")} .drive-embed-frame`);
    step(`${theme}: and that a newer one is there`, (await page.locator(`${block("image")} .drive-embed-meta`).innerText()).includes("newer"), await page.locator(`${block("image")} .drive-embed-meta`).innerText());
    await page.waitForSelector(`${PM} .drive-embed[data-state="deleted"]`);
    const deleted = await page.locator(`${PM} .drive-embed[data-state="deleted"]`).innerText();
    step(`${theme}: a deleted file says who deleted it, with Restore`, deleted.includes("Maya") && deleted.includes("Restore"), deleted.replace(/\n/g, " | "));
    await page.waitForSelector(`${PM} .drive-embed[data-state="closed"]`);
    await shot(page, tag("states"));
    await page.click(`${PM} .drive-embed[data-state="deleted"] button:has-text("Restore")`);
    step(`${theme}: Restore brings it back as its picture`, await page.waitForFunction(() => document.querySelectorAll('.drive-embed[data-state="found"][data-view="image"]').length === 2).then(() => true, () => false));
  }

  /* ---------- A paste of a Copy link ---------- */
  {
    await load(page, "Start\n");
    await emptyLine(page);
    await paste(page, L.logo);
    await page.waitForSelector(block("image"));
    step(`${theme}: a Copy link pasted on an empty line is an embed`, await has(page, embed("logo.svg", L.logo)));
    await undo(page);
    step(`${theme}: one undo leaves the chip`, (await has(page, chipMd("logo.svg", L.logo))) && (await hasNot(page, "![")) && (await page.locator(`${PM} .drive-embed`).count()) === 0);
    await undo(page);
    step(`${theme}: the next takes the link away`, await hasNot(page, "logo.svg"));

    await load(page, "Start\n");
    await page.locator(`${PM} > p`).last().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" and see ");
    await paste(page, L.logo);
    step(`${theme}: pasted in a sentence it is a chip`, (await has(page, `Start and see ${chipMd("logo.svg", L.logo)}`)) && (await page.locator(`${PM} .drive-embed`).count()) === 0);
  }

  /* ---------- The picker ---------- */
  {
    await load(page, "Start\n");
    await emptyLine(page);
    await page.keyboard.type("/pdf");
    await page.waitForSelector('.milkdown-slash-menu[data-show="true"]');
    const items = [await page.locator('.milkdown-slash-menu[data-show="true"]').innerText()];
    step(`${theme}: the slash menu finds Image, video or file by "pdf"`, items.some((t) => t.includes("Image, video or file")));
    await page.keyboard.press("Enter");
    await page.waitForSelector(picker);
    const search = `${picker} [data-testid="drive-picker-search"]`;
    step(
      `${theme}: it opens the picker, typing in its search box`,
      (await page.locator(search).count()) === 1 && (await page.evaluate((sel) => document.activeElement === document.querySelector(sel), search)) && (await hasNot(page, "/pdf")),
    );
    await shot(page, tag("picker"));
    // Words typed search the whole Drive; Enter puts the first found in.
    await page.keyboard.type("guidelines");
    await page.waitForSelector(`${picker} [data-testid="drive-picker-file-brand-guidelines.pdf"]`);
    const foundText = await page.locator(`${picker} .drive-pick-list`).innerText();
    step(`${theme}: a search finds a file, with where it is`, foundText.includes("Library / Brand") && !foundText.includes("launch-banner.png"), foundText.replace(/\n/g, " | ").slice(0, 120));
    await shot(page, tag("picker-search"));
    await page.keyboard.type("zzz");
    await page.waitForSelector(`${picker} .drive-pick-empty:has-text("No file matches.")`);
    step(`${theme}: one that finds nothing says so`, true);
    // ⌫ edits the words, and never goes up a folder while there are some.
    for (let i = 0; i < "guidelineszzz".length; i += 1) await page.keyboard.press("Backspace");
    await page.waitForSelector(`${picker} .drive-pick-row.is-nav:has-text("Library")`);
    step(`${theme}: cleared, it shows Recent and the sections again`, (await page.locator(picker).count()) === 1);
    await page.click(`${picker} .drive-pick-row.is-nav:has-text("Library") .drive-pick-main`);
    await page.click(`${picker} .drive-pick-row.is-nav:has-text("Brand") .drive-pick-main`);
    await page.waitForSelector('[data-testid="drive-picker-file-brand-guidelines.pdf"]');
    await shot(page, tag("picker-folder"));
    await page.click('[data-testid="drive-picker-file-launch-banner.png"] .drive-pick-main');
    await page.waitForSelector(block("image"));
    step(`${theme}: a file chosen in the picker is an embed`, (await has(page, embed("launch-banner.png", L.banner))) && (await page.locator(picker).count()) === 0);

    await emptyLine(page);
    await page.keyboard.press("Control+Shift+U");
    await page.waitForSelector(picker);
    const recent = await page.locator(`${picker} .drive-pick-list`).innerText();
    step(`${theme}: the keys open it, with what was used under Recent`, /recent/i.test(recent) && recent.includes("launch-banner.png"), recent.replace(/\n/g, " | ").slice(0, 120));
    await page.click(`${picker} [data-testid="drive-picker-file-launch-banner.png"] button:has-text("Insert as link")`);
    step(`${theme}: Insert as link writes a chip`, (await has(page, `\n\n${chipMd("launch-banner.png", L.banner)}\n`)) && (await page.locator(`${PM} .drive-embed`).count()) === 1);
    await page.keyboard.press("Control+Shift+U");
    await page.waitForSelector(picker);
    await page.keyboard.press("Escape");
    step(`${theme}: Esc closes it`, (await page.locator(picker).count()) === 0);
  }

  /* ---------- An upload into the note ---------- */
  {
    await load(page, "Start\n");
    await emptyLine(page);
    await page.keyboard.press("Control+Shift+U");
    await page.click('[data-testid="drive-picker-upload"]');
    await page.waitForFunction(() => document.querySelector(".drive-pick-dest")?.textContent.includes("Library / Marketing"));
    await shot(page, tag("picker-upload"));
    await page.evaluate(() => (window.__pick = [window.__drive.src("shot.png", 2_000_000)]));
    await page.click('[data-testid="drive-picker-choose"]');
    await page.waitForSelector(`${PM} .drive-embed[data-state="uploading"]`);
    let job = await page.evaluate(() => window.__drive.jobs()[0]);
    const up = await page.evaluate(() => window.__drive.calls.filter((c) => c.name === "upload").at(-1).args);
    const made = await page.evaluate(() => window.__drive.calls.filter((c) => c.name === "folderNew").map((c) => c.args));
    const marketing = await page.evaluate(() => window.__drive.folders().find((f) => f.name === "Marketing")?.id);
    step(`${theme}: the note's folder is made when it is missing`, made.length === 1 && made[0].join("|") === "||Marketing");
    step(`${theme}: the upload is started with keepBoth and reserve, into it`, up[1].keepBoth === true && up[2] === true && up[1].space === "" && up[1].folder === marketing, JSON.stringify(up));
    const reserved = L.banner.replace(ids.banner, job.reserved);
    step(`${theme}: the reserved link is written at once`, await has(page, embed("shot.png", reserved)));
    await page.evaluate((id) => window.__drive.send(id, 0.4), job.id);
    await page.waitForFunction(() => /Uploading/.test(document.querySelector(".drive-embed-up-words")?.textContent ?? ""));
    const words = await page.locator(".drive-embed-up-words").innerText();
    step(`${theme}: its block says how far it is`, /Uploading/.test(words) && (await page.locator(`${PM} .drive-embed-upbar button`).allInnerTexts()).join("|") === "Pause|Cancel", words);
    step(`${theme}: the Drive is not asked about a file that is not there yet`, (await page.evaluate((f) => window.__drive.calls.some((c) => c.name === "file" && c.args[0] === f), job.reserved)) === false);
    await shot(page, tag("uploading"));

    await page.click(`${PM} .drive-embed-upbar button:has-text("Pause")`);
    await page.waitForSelector(`${PM} .drive-embed-upbar button:has-text("Resume")`);
    step(`${theme}: Pause pauses it`, /Paused/.test(await page.locator(".drive-embed-up-words").innerText()));
    await page.click(`${PM} .drive-embed-upbar button:has-text("Resume")`);

    /* Started over: the link says the new id. */
    const again = await page.evaluate((id) => window.__drive.startOver(id), job.id);
    step(`${theme}: an upload started over rewrites its link`, (await has(page, embed("shot.png", L.banner.replace(ids.banner, again)))) && (await hasNot(page, job.reserved)) && (await page.locator(`${PM} .drive-embed[data-state="uploading"]`).count()) === 1);

    /* Cancel takes the block with it. */
    await page.click(`${PM} .drive-embed-upbar button:has-text("Cancel")`);
    step(`${theme}: Cancel removes the upload and its link`, (await hasNot(page, "shot.png")) && (await page.evaluate(() => window.__drive.jobs().length)) === 0 && (await page.locator(`${PM} .drive-embed`).count()) === 0);

    /* One that lands is the file's picture. */
    await emptyLine(page);
    await page.evaluate(() => {
      const file = new File([new Uint8Array(8)], "Screenshot.png", { type: "image/png" });
      const data = new DataTransfer();
      data.items.add(file);
      document.querySelector(".milkdown .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector(`${PM} .drive-embed[data-state="uploading"]`);
    job = await page.evaluate(() => window.__drive.jobs()[0]);
    step(`${theme}: a pasted file is held and uploads into the note`, (await page.evaluate(() => window.__drive.calls.some((c) => c.name === "held" && c.args[0] === "Screenshot.png"))) && (await has(page, embed("Screenshot.png", L.banner.replace(ids.banner, job.reserved)))) && (await page.evaluate(() => window.__drive.calls.filter((c) => c.name === "folderNew").length)) === 1);
    const before = await md(page);
    await page.evaluate((id) => window.__drive.land(id), job.id);
    await page.waitForSelector(block("image"));
    step(`${theme}: landed, the block is the file and the link is as it was`, (await md(page)) === before && (await page.locator(`${PM} .drive-embed[data-state="uploading"]`).count()) === 0);

    /* Dropped from another app, on an empty line. */
    await emptyLine(page);
    await page.locator(`${PM} > p`).last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const line = await page.locator(`${PM} > p`).last().boundingBox();
    await page.evaluate(([x, y]) => window.__drive.over(x, y), [line.x + 40, line.y + line.height / 2]);
    await page.evaluate(([x, y]) => window.__drive.drop(x, y, [window.__drive.src("brief.pdf", 900_000)]), [line.x + 40, line.y + line.height / 2]);
    await page.waitForSelector(`${PM} .drive-embed[data-state="uploading"]`);
    job = await page.evaluate(() => window.__drive.jobs()[0]);
    step(`${theme}: a file dropped on an empty line uploads as an embed`, await has(page, embed("brief.pdf", L.banner.replace(ids.banner, job.reserved))));
    await page.click(`${PM} .drive-embed-upbar button:has-text("Cancel")`);
    await hasNot(page, "brief.pdf");

    /* A refusal writes nothing, and says why. */
    const was = await md(page);
    await page.locator(`${PM} > p`).last().click();
    await page.keyboard.press("Control+Shift+U");
    await page.click('[data-testid="drive-picker-upload"]');
    await page.evaluate(() => (window.__pick = [window.__drive.src("huge.mov", 12_400_000_000)]));
    await page.click('[data-testid="drive-picker-choose"]');
    const told = await page.waitForFunction(() => window.__drive.notices.some((n) => n.includes("largest file")) || document.body.innerText.includes("largest file"), null, { timeout: 4000 }).then(() => true, () => false);
    step(`${theme}: a refused upload writes nothing and says why`, told && (await md(page)) === was && (await page.evaluate(() => window.__drive.jobs().length)) === 0);
    await page.keyboard.press("Escape");
  }

  step(`${theme}: no errors on the page`, errors.length === 0, errors.slice(0, 3).join(" ; "));
  await page.context().close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
