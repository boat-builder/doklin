// Drives a Drive file's tags and description, the filter bar and the
// workspace's search (docs/drive-plan.md, *Tags, descriptions and search*)
// over drive-thedrive-view.html: the REAL panel (src/DriveDetails.tsx) with
// the documents' tags row and New tag dialog, src/DriveFilterBar.tsx, the
// list's Tags column and src/WorkspaceSearch.tsx with its Drive group, over
// a Drive held in memory whose search reads `where` as the worker does.
// Screenshots land in shots/thedrive/, light and dark.
//
//   node verify-harness/drive-thedrive-tags.mjs [--port 1420]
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
const expect = (ok, detail = "") => {
  if (!ok) throw new Error(String(detail) || "not so");
};
const attempt = async (name, run) => {
  try {
    await run();
    step(name, true);
  } catch (e) {
    step(name, false, String(e.message ?? e).split("\n")[0]);
  }
};
const poll = async (check, ms = 4000) => {
  const until = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > until) throw new Error(`timed out: ${check}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {},
);
const allErrors = [];
async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => allErrors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && allErrors.push(m.text()));
  await page.goto(`${BASE}${query}`);
  return page;
}
const shot = async (page, name) => {
  await page.waitForTimeout(260);
  await page.screenshot({ path: `${SHOTS}${name}.png` });
};
const t = (id) => `[data-testid="${id}"]`;
const item = (name) => t(`drive-item-${name}`);
const text = (page, sel) => page.locator(sel).first().innerText();
const flat = async (page, sel) => (await text(page, sel)).replace(/\s+/g, " ").trim();
const names = (page) => page.locator('[data-testid^="drive-item-"]').evaluateAll((els) => els.map((e) => e.dataset.testid.slice("drive-item-".length)).filter((n) => n !== "tags" && n !== "place"));
const menuItem = (page, name) => page.locator(".tag-menu").getByRole(/menuitem/, { name, exact: true }).first();
const pick = (page, name) => page.locator(".tag-menu [role^='menuitem']").filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).first().click();
const notes = (page) => page.locator(t("drive-note")).allInnerTexts();
const last = (page, what) => page.evaluate((w) => window.__drive[w].at(-1), what);

for (const theme of ["light", "dark"]) {
  const tag = (n) => `tags-${n}-${theme}`;
  let page = await open(`?theme=${theme}&uploads=0`);
  await page.waitForSelector(item("Brand"));
  await page.dblclick(item("Brand"));
  await page.waitForSelector(item("logo.svg"));

  /* ---------- The panel: description, tags, who and when ---------- */

  await attempt(`${theme}: the panel says the description, the tags, and who made and edited it`, async () => {
    await page.click(item("logo.svg"));
    await page.waitForSelector(t("drive-details"));
    expect((await text(page, t("drive-desc"))) === "The mark, in one colour. Use the PNG below 24 px.", await text(page, t("drive-desc")));
    expect((await flat(page, t("tag-chip-Status"))) === "Status Final", await flat(page, t("tag-chip-Status")));
    expect((await flat(page, t("tag-chip-Owner"))) === "Owner Maya", await flat(page, t("tag-chip-Owner")));
    const info = await flat(page, t("drive-details-info"));
    expect(/^Created .+ by you Edited .+ by Maya · version 5$/.test(info), info);
    await shot(page, tag("panel"));
  });

  await attempt(`${theme}: a description is edited where it is, counted, and Esc keeps the old one`, async () => {
    await page.click(t("drive-desc"));
    await page.waitForSelector(t("drive-desc-box"));
    expect(await page.locator(t("drive-desc-box")).evaluate((el) => el === document.activeElement), "the box has the keys");
    expect((await text(page, t("drive-desc-count"))) === "49 of 1,000", await text(page, t("drive-desc-count")));
    await page.fill(t("drive-desc-box"), "Thrown away");
    await page.keyboard.press("Escape");
    await poll(async () => (await page.locator(t("drive-desc-box")).count()) === 0);
    expect((await text(page, t("drive-desc"))).startsWith("The mark"), "kept");
    expect((await page.locator(t("drive-details")).count()) === 1, "Esc left the panel open");
    await page.click(t("drive-desc"));
    await page.fill(t("drive-desc-box"), "The mark, in one colour.\nNever stretch it.");
    await shot(page, tag("describe"));
    await page.click(t("drive-desc-save"));
    await poll(async () => (await page.locator(t("drive-desc-box")).count()) === 0);
    expect((await text(page, t("drive-desc"))) === "The mark, in one colour.\nNever stretch it.", await text(page, t("drive-desc")));
  });

  await attempt(`${theme}: a file with no description offers one`, async () => {
    await page.click(item("palette.webp"));
    await poll(async () => (await text(page, t("drive-details-name"))) === "palette.webp");
    expect((await text(page, t("drive-desc"))) === "Add a description", await text(page, t("drive-desc")));
    expect(await page.locator(t("tag-add")).isVisible(), "Add tag is there to find");
  });

  await attempt(`${theme}: a chip's menu changes the value, as a note's does`, async () => {
    await page.click(item("logo.svg"));
    await poll(async () => (await text(page, t("drive-details-name"))) === "logo.svg");
    await page.click(t("tag-chip-Status"));
    await page.waitForSelector(".tag-menu");
    await shot(page, tag("chip-menu"));
    await pick(page, "In review");
    await poll(async () => (await flat(page, t("tag-chip-Status"))) === "Status In review");
    const call = await last(page, "tagCalls");
    expect(JSON.stringify(call.set) === JSON.stringify([{ name: "Status", value: "In review" }]), JSON.stringify(call.set));
  });

  await attempt(`${theme}: Add tag gives a date, and a person tag says who is told once`, async () => {
    await page.click(t("tag-add"));
    await page.waitForSelector(".tag-menu");
    await pick(page, "Due");
    await page.waitForSelector(".tag-menu input");
    await page.keyboard.type("2027-01-15");
    await page.keyboard.press("Enter");
    await poll(async () => (await page.locator(t("tag-chip-Due")).count()) === 1);
    expect((await last(page, "tagCalls")).set[0].value === "2027-01-15", JSON.stringify(await last(page, "tagCalls")));
    await page.click(t("tag-chip-Owner"));
    await page.waitForSelector(t("tag-person-find"));
    await page.keyboard.type("Arj");
    await pick(page, "Arjun");
    await poll(async () => (await flat(page, t("tag-chip-Owner"))) === "Owner Arjun");
    const set = (await last(page, "tagCalls")).set[0];
    expect(set.person === "u-arjun" && set.value === "Arjun", JSON.stringify(set));
    await poll(async () => (await notes(page)).some((n) => n.includes("Arjun is told once.")));
    await shot(page, tag("told"));
  });

  await attempt(`${theme}: New tag… is the documents' dialog, and the file gets the new tag`, async () => {
    await page.click(item("palette.webp"));
    await poll(async () => (await text(page, t("drive-details-name"))) === "palette.webp");
    await page.click(t("tag-add"));
    await page.waitForSelector(".tag-menu");
    await pick(page, "New tag…");
    await page.waitForSelector(t("tag-new-dialog"));
    await page.fill(t("tag-new-name"), "Channel");
    await page.fill(t("tag-new-values"), "Web\nPrint");
    await poll(async () => (await page.locator(t("tag-new-gets")).count()) === 1);
    expect(/this file gets/i.test(await text(page, t("tag-new-dialog"))), "says file, not note");
    expect((await text(page, t("tag-new-dialog"))).includes("what a file can have for it"), "and what a tag is, for a file");
    await shot(page, tag("new-tag"));
    await page.click(t("tag-new-create"));
    await poll(async () => (await page.locator(t("tag-new-dialog")).count()) === 0);
    await poll(async () => (await page.locator(t("tag-chip-Channel")).count()) === 1);
    expect((await flat(page, t("tag-chip-Channel"))) === "Channel Web", await flat(page, t("tag-chip-Channel")));
  });

  await attempt(`${theme}: a chip's menu removes the tag`, async () => {
    await page.click(t("tag-chip-Channel"));
    await page.waitForSelector(".tag-menu");
    await pick(page, "Remove");
    await poll(async () => (await page.locator(t("tag-chip-Channel")).count()) === 0);
    expect((await last(page, "tagCalls")).set[0].value === null, "value null");
  });

  /* ---------- The list's Tags column ---------- */

  await attempt(`${theme}: the list has a Tags column`, async () => {
    await page.click('[aria-label="List"]');
    await page.waitForSelector(t("drive-list"));
    const head = (await text(page, ".drive-lrow.is-head")).replace(/\s+/g, " ");
    expect(head === "Name Tags Version Size Updated By", head);
    const said = await text(page, `${item("logo.svg")} ${t("drive-item-tags")}`);
    expect(said.startsWith("In review · "), said);
    await shot(page, tag("list"));
    await page.click('[aria-label="Grid"]');
  });

  /* ---------- The filter bar ---------- */

  await attempt(`${theme}: the box filters the folder and everything beneath it, each file with its place`, async () => {
    expect((await page.getAttribute(t("drive-filter-box"), "placeholder")) === "Filter Brand", await page.getAttribute(t("drive-filter-box"), "placeholder"));
    await page.fill(t("drive-filter-box"), "logo");
    await poll(async () => (await text(page, t("drive-filter-count"))) === "2 files");
    const got = await names(page);
    expect(got.includes("logo.svg") && got.includes("brand-guidelines.pdf") && !got.includes("Logos"), got.join(","));
    const asked = await last(page, "searches");
    expect(asked.q === "logo" && asked.within.folder !== "" && asked.within.space === "", JSON.stringify(asked));
    expect((await text(page, t("drive-filter-here"))) === "Brand and its folders", await text(page, t("drive-filter-here")));
    await shot(page, tag("filter"));
  });

  await attempt(`${theme}: The whole Drive looks everywhere this person opens`, async () => {
    await page.click(t("drive-filter-whole"));
    await poll(async () => (await text(page, t("drive-filter-count"))) === "3 files");
    expect((await names(page)).includes("pitch-deck.key"), (await names(page)).join(","));
    expect((await last(page, "searches")).within === undefined, "no within");
    await page.click('[aria-label="List"]');
    await page.waitForSelector(t("drive-list"));
    const place = await text(page, `${item("pitch-deck.key")} ${t("drive-item-place")}`);
    expect(place === "My files", place);
    const brand = await text(page, `${item("logo.svg")} ${t("drive-item-place")}`);
    expect(brand === "Library / Brand", brand);
    await shot(page, tag("filter-whole"));
    await page.click('[aria-label="Grid"]');
    await page.click(t("drive-filter-here"));
    await poll(async () => (await text(page, t("drive-filter-count"))) === "2 files");
  });

  await attempt(`${theme}: the chips: a type, a tag's value, a person and a span`, async () => {
    await page.fill(t("drive-filter-box"), "");
    await poll(async () => (await page.locator(t("drive-filter-said")).count()) === 0);
    await page.click(t("drive-filter-kind"));
    await page.waitForSelector(".tag-menu");
    await shot(page, tag("filter-type"));
    await pick(page, "PDFs");
    await poll(async () => (await text(page, t("drive-filter-count"))) === "1 file");
    expect((await text(page, t("drive-filter-kind"))) === "Type: PDFs", await text(page, t("drive-filter-kind")));
    expect((await last(page, "searches")).kind === "pdf", "kind");
    await page.click(t("drive-filter-tag"));
    await pick(page, "Status");
    await pick(page, "In review");
    await poll(async () => (await last(page, "searches")).where?.[0] === "Status:In review");
    expect((await text(page, t("drive-filter-tag"))) === "Status: In review", await text(page, t("drive-filter-tag")));
    await poll(async () => (await text(page, t("drive-filter-count"))) === "1 file");
    await page.click('[aria-label="Clear Type"]');
    await poll(async () => (await text(page, t("drive-filter-count"))) === "2 files");
    await page.click(t("drive-filter-by"));
    await page.waitForSelector(".tag-menu");
    await shot(page, tag("filter-person"));
    await pick(page, "Maya");
    await poll(async () => (await last(page, "searches")).where?.includes("Edited by:u-maya"));
    await poll(async () => (await text(page, t("drive-filter-count"))) === "1 file");
    expect((await names(page)).join() === "logo.svg", (await names(page)).join());
    await page.click(t("drive-filter-when"));
    await pick(page, "Today");
    await poll(async () => (await last(page, "searches")).where?.some((w) => w.startsWith("Edited:>=")));
    await shot(page, tag("filter-chips"));
  });

  await attempt(`${theme}: nothing found says so, and offers the whole Drive`, async () => {
    await page.fill(t("drive-filter-box"), "zebra");
    await page.waitForSelector(t("drive-filter-none"));
    expect((await text(page, t("drive-filter-none"))).includes("No file here matches."), await text(page, t("drive-filter-none")));
    await shot(page, tag("filter-none"));
    await page.click(t("drive-filter-widen"));
    await poll(async () => (await last(page, "searches")).within === undefined);
    await page.click(t("drive-filter-clear"));
    await poll(async () => (await page.locator(t("drive-filter-said")).count()) === 0);
    await page.waitForSelector(item("Logos"));
    expect((await page.inputValue(t("drive-filter-box"))) === "", "the box is empty");
  });

  await attempt(`${theme}: a tagged row of the Notifications list opens the file with its panel`, async () => {
    await page.evaluate(() => window.__drive.openTagged(window.__drive.ids.logo));
    await page.waitForSelector(".dv");
    await page.waitForSelector(`.dv ${t("drive-details")}`);
    expect((await text(page, ".dv-name")) === "logo.svg", "the file");
    expect((await page.locator(`.dv ${t("tag-chip-Owner")}`).count()) === 1, "its tags are there");
    await shot(page, tag("from-tagged"));
    await page.keyboard.press("Escape");
    await poll(async () => (await page.locator(".dv").count()) === 0);
  });
  await page.close();

  /* ---------- The workspace's search ---------- */

  page = await open(`?theme=${theme}&uploads=0&search=1&mac=1`);
  await page.waitForSelector(".ws-search");

  await attempt(`${theme}: the search finds documents and Drive files, each in its group with its count`, async () => {
    await page.fill("#ws-search-input", "logo");
    await page.waitForSelector(t("ws-group-drive"));
    await page.waitForSelector(t("ws-group-docs"));
    expect((await flat(page, t("ws-search-only-all"))) === "All 4", await flat(page, t("ws-search-only-all")));
    expect((await flat(page, t("ws-search-only-docs"))) === "Documents 1", await flat(page, t("ws-search-only-docs")));
    expect((await flat(page, t("ws-search-only-drive"))) === "Drive 3", await flat(page, t("ws-search-only-drive")));
    // Opened from the Drive: its group comes first.
    const order = await page.locator(".ws-group").evaluateAll((els) => els.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((e) => e.dataset.testid));
    expect(order.join() === "ws-group-drive,ws-group-docs", order.join());
    const row = await flat(page, `${t("ws-found")} >> nth=0`);
    expect(row.includes("logo.svg") && row.includes("Library / Brand") && row.includes("v5") && row.includes("Maya"), row);
    const lined = await page.locator(t("ws-found")).filter({ hasText: "pitch-deck.key" }).innerText();
    expect(lined.includes("with the logo on every slide") && lined.includes("My files"), lined);
    expect((await page.locator(`${t("ws-found")} mark`).count()) >= 3, "the words are marked");
    await shot(page, tag("search"));
  });

  await attempt(`${theme}: All | Documents | Drive shows one group`, async () => {
    await page.click(t("ws-search-only-drive"));
    expect((await page.locator(t("ws-group-docs")).count()) === 0 && (await page.locator(t("ws-found")).count()) === 3, "only the Drive's");
    await page.click(t("ws-search-only-docs"));
    expect((await page.locator(t("ws-group-drive")).count()) === 0 && (await page.locator(t("ws-group-docs")).count()) === 1, "only the documents'");
    await page.click(t("ws-search-only-all"));
  });

  await attempt(`${theme}: a tag's token is asked of the Drive as it was typed`, async () => {
    await page.fill("#ws-search-input", "status:final");
    await poll(async () => (await last(page, "searches"))?.where?.[0] === "Status:Final");
    await poll(async () => (await page.locator(t("ws-found")).count()) === 1);
    expect((await text(page, t("ws-found"))).includes("logo.svg"), await text(page, t("ws-found")));
    await page.fill("#ws-search-input", "logo");
    await poll(async () => (await page.locator(t("ws-found")).count()) === 3);
  });

  await attempt(`${theme}: a Drive result opens the viewer, whose Back says Search and goes there`, async () => {
    await page.locator(t("ws-found")).filter({ hasText: "pitch-deck.key" }).click();
    await page.waitForSelector(".dv");
    expect((await text(page, ".dv-name")) === "pitch-deck.key", await text(page, ".dv-name"));
    expect((await flat(page, ".dv-back")) === "Search", await flat(page, ".dv-back"));
    await shot(page, tag("search-viewer"));
    await page.click(".dv-back");
    await poll(async () => (await page.locator(".dv").count()) === 0);
    await page.waitForSelector(".ws-search");
    expect((await page.inputValue("#ws-search-input")) === "logo", "the search is as it was");
    await poll(() => page.evaluate(() => document.activeElement?.id === "ws-search-input"));
    expect((await page.locator(t("ws-found")).count()) === 3, "and its results");
  });
  await page.close();

  page = await open(`?theme=${theme}&uploads=0&search=1&mac=1&offline=1`);
  await page.waitForSelector(".ws-search");
  await attempt(`${theme}: offline, the documents are found and the Drive says why it is not`, async () => {
    await page.fill("#ws-search-input", "logo");
    await page.waitForSelector(t("ws-drive-error"));
    expect((await text(page, t("ws-drive-error"))) === "Drive files can't be searched offline.", await text(page, t("ws-drive-error")));
    expect((await page.locator(t("ws-group-docs")).count()) === 1, "the documents are there");
    await shot(page, tag("search-offline"));
  });
  await page.close();
}

step("no errors on the page", allErrors.length === 0, allErrors.slice(0, 3).join(" | "));
await browser.close();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
