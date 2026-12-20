// Drives the REAL App over tags.html (a pretend connected workspace held in
// memory) through a note's tags: the chips right below the title, set from
// their menus, and the workspace's tags they come from, in Settings.
//
// The walk: a note's tags show in the list's order and spelling, the rest of
// its block in a closed disclosure; a chip's menu sets a value in place
// (nothing else in the file changes) and a tag set while typing lands with
// the typing; *+ Tag* on a note with none adds a block, and removing the
// tag gives back the bytes; a value the list doesn't have is marked; *New
// tag…* changes the list and the note; a value renamed in *Edit* rewrites
// every note that has it, the open one through its save path, CRLF kept,
// with both values listed meanwhile; a tag renamed keeps its place in the
// list; `name:value` in search finds notes by tag; Settings' *Tags* lists
// the tags and what their values mean, makes and changes one; a deleted
// tag's lines stay as plain frontmatter; a change from elsewhere to the
// open note's block shows without a reload; an html document has no tags;
// a tag that takes a day, and one that takes a person, picked from the
// workspace's people and found by whom it means; the four automatic tags,
// off until Settings shows them, in Info and in search; and a folder that
// isn't connected has none.
//
// `PORT` picks the vite server (default 1420).
import { chromium, webkit } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const PORT = process.env.PORT ?? "1420";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 6000, every = 50) {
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
// End does not move the caret in a Mac's WebKit; Cmd+Right does.
const LINE_END = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

// ENGINE=webkit runs it in WebKit (Safari's engine, as the Mac app).
const browser =
  process.env.ENGINE === "webkit"
    ? await webkit.launch()
    : await chromium.launch(
        existsSync("/opt/pw-browsers/chromium")
          ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
          : {},
      );
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.log("PAGEERROR:", e.message);
});

const ROOT = "/Team notes/Library";
const pane = () => page.locator(".editor-pane.is-focused");
const editor = () => pane().locator(".ProseMirror");
const chips = () => pane().locator(".doc-tags-row .tag-chip");
const chipTexts = () => chips().evaluateAll((els) => els.map((el) => el.innerText.replace(/\s+/g, " ").trim()));
const chip = (name) => pane().locator(`[data-testid="tag-chip-${name}"]`);
const menu = () => page.locator(".tag-menu");
const menuItem = (label) => menu().getByRole("menuitem", { name: label, exact: true }).or(menu().getByRole("menuitemradio", { name: label, exact: true }));
const activeLabel = () => page.locator(".tab.is-active .tab-label").innerText();
const row = (path) => page.locator(`[data-tree-path="${path}"]`);
const text = (path) => page.evaluate((p) => window.__tags.doc(p)?.text ?? null, path);
const tagsNow = () => page.evaluate(() => window.__tags.tags());
const tagCalls = () => page.evaluate(() => window.__tags.tagCalls());
const page_ = () => page.locator('[data-testid="tags-settings"]');
const openTagsPage = async () => {
  await page.locator(".settings-fab").click();
  await page.locator('[data-testid="settings-tags"]').click();
  await poll(async () => (await page_().count()) === 1);
};
const open = async (path, label) => {
  await row(path).click();
  await poll(async () => (await activeLabel()) === label);
  await poll(async () => (await pane().locator(".doc-title textarea").inputValue()) === label);
};

await page.goto(`http://localhost:${PORT}/verify-harness/tags.html`);
await poll(async () => (await activeLabel()) === "Launch plan");
await poll(async () => (await chips().count()) === 2);

/* 1 — the note's tags, right below its title, in the list's order and
       spelling; the rest of its block in a closed disclosure. */
{
  // The title and the tags are the first two things in the note's editor.
  const order = await pane().locator(".editor-wrap .ProseMirror").evaluate((note) =>
    [...note.children].slice(0, 3).map((el) =>
      el.querySelector(":scope > .doc-title") ? "title" : el.querySelector(":scope > .doc-tags") ? "tags" : "note",
    ),
  );
  const disclosure = pane().locator(".doc-frontmatter-more");
  step(
    "a note's tags show right below its title, in the list's order and spelling, the rest of the block in a closed disclosure",
    JSON.stringify(await chipTexts()) === JSON.stringify(["Status Doing", "Priority p1"]) &&
      JSON.stringify(order) === JSON.stringify(["title", "tags", "note"]) &&
      (await disclosure.count()) === 1 &&
      !(await disclosure.evaluate((el) => el.open)) &&
      (await disclosure.locator("pre").textContent()).includes("owner: ada") &&
      !(await editor().innerText()).includes("owner"),
    JSON.stringify({ chips: await chipTexts(), order }),
  );
  await settle(250); // past the menus' and dialogs' fade-in
  await page.screenshot({ path: SHOTS + "tags-01-row.png" });
}

/* 2 — a chip's menu: its values with the current one checked, Remove, and
       Edit. Choosing one rewrites that line in place and nothing else. */
{
  await chip("Status").click();
  await poll(async () => (await menu().count()) === 1);
  const items = await menu().locator("button").evaluateAll((els) => els.map((el) => `${el.innerText.trim()}${el.getAttribute("aria-checked") === "true" ? "✓" : ""}`));
  await settle(250); // past the menus' and dialogs' fade-in
  await page.screenshot({ path: SHOTS + "tags-02-menu.png" });
  await menuItem("Done").click();
  await poll(async () => (await text(`${ROOT}/Launch plan.md`)).includes("Status: Done"));
  step(
    "a chip's menu lists the values with the current one checked; choosing one rewrites that line in place and nothing else",
    JSON.stringify(items) === JSON.stringify(["Todo", "Doing✓", "Done", "Remove", "Edit Status…"]) &&
      (await text(`${ROOT}/Launch plan.md`)) ===
        "---\nStatus: Done\npriority: p1\nowner: ada\n---\n## Goals\n\nShip the launch to ten teams by the end of the quarter.\n" &&
      JSON.stringify(await chipTexts()) === JSON.stringify(["Status Done", "Priority p1"]) &&
      (await menu().count()) === 0,
    JSON.stringify(items),
  );
}

/* 3 — a tag set while typing lands with what was typed, and no conflict. */
{
  await editor().locator("p").first().click();
  await page.keyboard.press(LINE_END);
  await page.keyboard.type(" Then twenty.");
  await chip("Priority").click();
  await menuItem("p2").click();
  await poll(async () => {
    const t = await text(`${ROOT}/Launch plan.md`);
    return t.includes("priority: p2") === false && t.includes("Priority: p2") && t.includes("Then twenty.");
  });
  await settle(900);
  step(
    "a tag set while typing lands with what was typed, and nothing conflicts",
    (await text(`${ROOT}/Launch plan.md`)).startsWith("---\nStatus: Done\nPriority: p2\nowner: ada\n---\n") &&
      (await text(`${ROOT}/Launch plan.md`)).includes("quarter. Then twenty.") &&
      (await page.locator(".conflict-banner").count()) === 0,
  );
}

/* 4 — a note with no tags: *Add tag* while the pointer is over its top; its
       menu offers the tags and their values; Remove gives back the bytes. */
{
  // As the note stands once open: opening a note can already save the
  // editor's form of it (a `-` list as `*`), as it does without tags.
  await open(`${ROOT}/Ideas.md`, "Ideas");
  await settle(1500);
  const before = await text(`${ROOT}/Ideas.md`);
  const add = pane().locator('[data-testid="tag-add"]');
  await page.mouse.move(5, 790);
  await settle(250);
  const hidden = await add.evaluate((el) => getComputedStyle(el).opacity);
  await pane().locator(".doc-title").hover();
  await settle(250);
  const shown = await add.evaluate((el) => getComputedStyle(el).opacity);
  await add.click();
  // Each item's words, then its arrow: read apart, as engines lay a
  // flex item's text out differently in innerText.
  const level1 = await menu()
    .locator("button")
    .evaluateAll((els) =>
      els.map((el) => {
        const words = el.cloneNode(true);
        const more = words.querySelector(".tag-menu-more");
        more?.remove();
        const said = words.textContent.replace(/\s+/g, " ").trim();
        return more ? `${said} ${more.textContent}` : said;
      }),
    );
  await menu().locator("button", { hasText: "Status" }).click();
  await poll(async () => (await menu().locator("button").first().innerText()).includes("Status"));
  await menuItem("Todo").click();
  await poll(async () => (await text(`${ROOT}/Ideas.md`)) === `---\nStatus: Todo\n---\n${before}`);
  const chipAfter = JSON.stringify(await chipTexts());
  await chip("Status").click();
  await menuItem("Remove").click();
  await poll(async () => (await text(`${ROOT}/Ideas.md`)) === before);
  step(
    "a note with no tags shows Add tag over its top; the menu offers the tags and their values; Remove gives back the bytes",
    hidden === "0" &&
      shown === "1" &&
      JSON.stringify(level1) === JSON.stringify(["Status ›", "Priority ›", "New tag…"]) &&
      chipAfter === JSON.stringify(["Status Todo"]) &&
      (await chips().count()) === 0,
    JSON.stringify({ hidden, shown, level1, chipAfter }),
  );
}

/* 5 — a value the list doesn't have: kept, marked, and said. */
{
  await open(`${ROOT}/Old.md`, "Old");
  await chip("Status").click();
  const first = menu().locator("button").first();
  step(
    "a value the list doesn't have shows marked, with why, and its menu shows it checked",
    (await chip("Status").getAttribute("class")).includes("is-unknown") &&
      (await chip("Status").getAttribute("title")) === "Blocked isn't one of Status's values." &&
      (await first.innerText()).startsWith("Blocked") &&
      (await first.getAttribute("aria-checked")) === "true" &&
      (await first.isDisabled()),
  );
  await page.keyboard.press("Escape");
  await poll(async () => (await menu().count()) === 0);
}

/* 6 — *New tag…* from a note: a name already taken is said; the list gets
       the tag and the note the value picked. */
{
  await open(`${ROOT}/Ideas.md`, "Ideas");
  await pane().locator(".doc-title").hover();
  await pane().locator('[data-testid="tag-add"]').click();
  await menuItem("New tag…").click();
  const dialog = page.locator('[data-testid="tag-new-dialog"]');
  await dialog.locator('[data-testid="tag-new-name"]').fill("status");
  await dialog.locator('[data-testid="tag-new-values"]').fill("A\nB");
  await dialog.locator('[data-testid="tag-new-create"]').click();
  const taken = await dialog.locator(".modal-error").innerText();
  await dialog.locator('[data-testid="tag-new-name"]').fill("Area");
  await dialog.locator('[data-testid="tag-new-values"]').fill("Web\niPhone\n");
  await dialog.locator('[data-testid="tag-new-desc"]').fill("  Which part of the product.  ");
  await dialog.locator('[data-testid="tag-new-gets"]').selectOption("iPhone");
  await page.screenshot({ path: SHOTS + "tags-03-new.png" });
  await dialog.locator('[data-testid="tag-new-create"]').click();
  await poll(async () => (await dialog.count()) === 0);
  const list = await tagsNow();
  step(
    "New tag says a taken name, then puts the tag at the end of the list, what its values mean trimmed, and gives the note the value picked",
    taken === "There's already a tag called Status." &&
      JSON.stringify(list.map((d) => d.name)) === JSON.stringify(["Status", "Priority", "Area"]) &&
      JSON.stringify(list[2]) === JSON.stringify({ name: "Area", values: ["Web", "iPhone"], desc: "Which part of the product." }) &&
      (await text(`${ROOT}/Ideas.md`)).startsWith("---\nArea: iPhone\n---\n") &&
      JSON.stringify(await chipTexts()) === JSON.stringify(["Area iPhone"]),
    `${taken} ${JSON.stringify(list)}`,
  );
}

/* 7 — a value renamed in Edit: the list, then every note that has it, the
       open one through its save path; a note's own line endings kept. */
{
  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  await chip("Status").click();
  await menuItem("Edit Status…").click();
  const dialog = page.locator('[data-testid="tag-edit-dialog"]');
  await dialog.locator('[data-testid="tag-edit-value-1"]').fill("In progress");
  const effect = await dialog.locator('[data-testid="tag-edit-effect"]').innerText();
  const desc = await dialog.locator('[data-testid="tag-edit-desc"]').inputValue();
  await settle(250); // past the menus' and dialogs' fade-in
  await page.screenshot({ path: SHOTS + "tags-04-edit.png" });
  const calls = (await tagCalls()).length;
  await dialog.locator('[data-testid="tag-edit-save"]').click();
  await poll(async () => (await text(`${ROOT}/Projects/Beta.md`)).includes("In progress"));
  await poll(async () => (await page.locator(".toast", { hasText: "changed to match" }).count()) === 1);
  const made = (await tagCalls()).slice(calls);
  step(
    "a value renamed lists both while every note that has it is rewritten, the open one too, each note's line endings kept",
    effect.includes("Doing") &&
      desc === "Where a piece of work is." &&
      JSON.stringify(made.map((c) => c.def?.values)) === JSON.stringify([["Todo", "Doing", "In progress", "Done"], ["Todo", "In progress", "Done"]]) &&
      JSON.stringify((await tagsNow())[0]) === JSON.stringify({ name: "Status", values: ["Todo", "In progress", "Done"], desc: "Where a piece of work is." }) &&
      (await text(`${ROOT}/Roadmap.md`)) === "---\nStatus: In progress\n---\n## Now\n\nTags on notes.\n" &&
      (await text(`${ROOT}/Projects/Beta.md`)) === "---\r\nStatus: In progress\r\n---\r\nTen teams in the beta.\r\n" &&
      (await text(`${ROOT}/Projects/Notes.md`)) === "---\nStatus: Todo\n---\nNothing yet.\n" &&
      JSON.stringify(await chipTexts()) === JSON.stringify(["Status In progress"]) &&
      (await page.locator(".toast", { hasText: "2 notes changed to match." }).count()) === 1 &&
      (await page.locator(".conflict-banner").count()) === 0,
    `${effect} ${JSON.stringify(made)}`,
  );
}

/* 8 — a tag renamed: every note's line, and the list keeps its order. */
{
  await chip("Status").click();
  await menuItem("Edit Status…").click();
  const dialog = page.locator('[data-testid="tag-edit-dialog"]');
  await dialog.locator('[data-testid="tag-edit-name"]').fill("Stage");
  const calls = (await tagCalls()).length;
  await dialog.locator('[data-testid="tag-edit-save"]').click();
  await poll(async () => (await text(`${ROOT}/Projects/Notes.md`)).includes("Stage: Todo"));
  await poll(async () => (await tagCalls()).length === calls + 4);
  const made = (await tagCalls()).slice(calls).map((c) => (c.remove ? `-${c.remove}` : `${c.set}=${c.def.name}`));
  step(
    "a tag renamed rewrites every note's line, lists the old name meanwhile, and keeps its place in the list",
    JSON.stringify(made) === JSON.stringify(["Status=Stage", "Status=Status", "-Status", "Stage=Stage"]) &&
      JSON.stringify((await tagsNow()).map((d) => d.name)) === JSON.stringify(["Stage", "Priority", "Area"]) &&
      (await tagsNow())[0].desc === "Where a piece of work is." &&
      (await text(`${ROOT}/Launch plan.md`)).startsWith("---\nStage: Done\nPriority: p2\n") &&
      (await text(`${ROOT}/Old.md`)) === "---\nStage: Blocked\n---\nWaiting on the vendor.\n" &&
      (await text(`${ROOT}/Roadmap.md`)).startsWith("---\nStage: In progress\n---\n") &&
      JSON.stringify(await chipTexts()) === JSON.stringify(["Stage In progress"]),
    JSON.stringify(made),
  );
}

/* 9 — `name:value` in search: notes by tag, with or without words. */
{
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+F" : "Control+Shift+F");
  const input = page.locator(".ws-search-input");
  await poll(async () => (await input.count()) === 1);
  const names = () => page.locator(".ws-result-file-name").evaluateAll((els) => els.map((el) => el.innerText));
  await input.fill('stage:"in progress"');
  await poll(async () => (await names()).length === 2);
  const byTag = await names();
  await input.fill("stage:done launch");
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Launch plan"]));
  const lines = await page.locator(".ws-result-preview mark").first().innerText();
  await input.fill("owner:ada");
  await poll(async () => (await page.locator(".sidebar-message", { hasText: "No results" }).count()) === 1);
  step(
    "name:value in search finds the notes with that tag; with words, lines from those notes; any other x:y is words",
    JSON.stringify(byTag) === JSON.stringify(["Beta", "Roadmap"]) && lines.toLowerCase() === "launch",
    JSON.stringify(byTag),
  );
  await input.press("Escape");
}

/* 10 — Settings' Tags: each tag with its values and what they mean, Edit
        on each, and New tag; both come back to the list. */
{
  await openTagsPage();
  const rows = () => page_().locator(".tags-page-row").evaluateAll((els) => els.map((el) => el.innerText.replace(/\s+/g, " ").trim()));
  const listed = await rows();
  await settle(250); // past the menus' and dialogs' fade-in
  await page.screenshot({ path: SHOTS + "tags-05-settings.png" });
  await page_().locator('[data-testid="tags-new"]').click();
  await page_().locator('[data-testid="tag-new-name"]').fill("Size");
  await page_().locator('[data-testid="tag-new-values"]').fill("S\nM\nL");
  const gets = await page_().locator('[data-testid="tag-new-gets"]').count();
  await page_().locator('[data-testid="tag-new-create"]').click();
  await poll(async () => (await rows()).length === 4);
  await page_().locator('[data-testid="tags-edit-Priority"]').click();
  await page_().locator('[data-testid="tag-edit-desc"]').fill("p1 first.");
  await page_().locator('[data-testid="tag-edit-save"]').click();
  await poll(async () => (await tagsNow())[1].desc === "p1 first.");
  await poll(async () => (await rows()).length === 4);
  step(
    "Settings' Tags lists each tag with its values and what they mean; New tag adds one at the end, Edit changes what they mean, and both come back to the list",
    JSON.stringify(listed) ===
      JSON.stringify([
        "Stage Edit Todo In progress Done Where a piece of work is.",
        "Priority Edit p1 p2 p3 How soon it matters: p1 first.",
        "Area Edit Web iPhone Which part of the product.",
      ]) &&
      gets === 0 &&
      JSON.stringify((await tagsNow()).at(-1)) === JSON.stringify({ name: "Size", values: ["S", "M", "L"] }) &&
      (await rows())[1] === "Priority Edit p1 p2 p3 p1 first.",
    JSON.stringify({ listed, now: await rows() }),
  );
}

/* 11 — a tag deleted: it leaves the list, and notes keep their line as
        plain frontmatter. */
{
  await page_().locator('[data-testid="tags-edit-Area"]').click();
  await page_().locator('[data-testid="tag-edit-delete"]').click();
  await page_().locator('[data-testid="tag-edit-delete-confirm"]').click();
  await poll(async () => !(await tagsNow()).some((d) => d.name === "Area"));
  await poll(async () => (await page_().locator(".tags-page-row").count()) === 3);
  await page.keyboard.press("Escape");
  await poll(async () => (await page_().count()) === 0);
  await open(`${ROOT}/Ideas.md`, "Ideas");
  step(
    "a deleted tag leaves the list, and a note keeps its line as plain frontmatter",
    (await text(`${ROOT}/Ideas.md`)).startsWith("---\nArea: iPhone\n---\n") &&
      (await chips().count()) === 0 &&
      (await pane().locator(".doc-frontmatter-more pre").textContent()) === "Area: iPhone",
  );
}

/* 12 — the open note's block changed somewhere else: the chips follow, and
        the editor is left alone. */
{
  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  await editor().locator("p").first().click();
  const marker = await editor().evaluate((el) => {
    el.dataset.same = "yes";
    return el.dataset.same;
  });
  await page.evaluate((p) => window.__tags.external(p, "---\nStage: Done\npriority: p3\n---\n## Now\n\nTags on notes.\n"), `${ROOT}/Roadmap.md`);
  await poll(async () => JSON.stringify(await chipTexts()) === JSON.stringify(["Stage Done", "Priority p3"]));
  step(
    "a change from elsewhere to the open note's tags shows at once, and the editor isn't reloaded",
    marker === "yes" && (await editor().evaluate((el) => el.dataset.same)) === "yes",
  );
}

/* 13 — an html document has no tags. */
{
  if ((await row(`${ROOT}/Projects/Pricing.html`).count()) === 0) await row(`${ROOT}/Projects`).click();
  await row(`${ROOT}/Projects/Pricing.html`).click();
  await poll(async () => (await activeLabel()) === "Pricing");
  await settle();
  step("an html document has no tags row", (await page.locator(".editor-pane.is-focused .doc-tags").count()) === 0);
}

/* 14 — a date tag: made in Settings' Tags as one that takes a day; a note
        gets a day from words or from the calendar, by pointer or by keys,
        written as 2026-12-20 and shown as Dec 20; a line that isn't a day
        is marked; search finds the days before or after one; and a board
        is never grouped by it. */
{
  await openTagsPage();
  await page_().locator('[data-testid="tags-new"]').click();
  await page_().locator('[data-testid="tag-new-name"]').fill("Due");
  await page_().locator('[data-testid="tag-new-kind-date"]').click();
  const valuesField = await page_().locator('[data-testid="tag-new-values"]').count();
  await page_().locator('[data-testid="tag-new-create"]').click();
  await poll(async () => (await tagsNow()).some((d) => d.name === "Due"));
  await poll(async () => (await page_().locator(".tags-page-row").count()) === 4);
  const listed = await page_().locator('[data-testid="tags-row-Due"]').innerText();
  await page.keyboard.press("Escape");
  await poll(async () => (await page_().count()) === 0);

  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  const thisYear = new Date().getFullYear();
  const short = (d) => (thisYear === 2026 ? d : `${d}, 2026`);
  await pane().locator('[data-testid="tag-add"]').click();
  await menuItem("Due").click();
  const words = menu().locator('[data-testid="day-picker-words"]');
  const focused = await words.evaluate((el) => el === document.activeElement);
  await words.fill("dec 2026");
  const none = await menu().locator(".day-picker-said").innerText();
  await words.fill("2026-12-20");
  const said = await menu().locator(".day-picker-said").innerText();
  await settle(250); // past the menus' and dialogs' fade-in
  await page.screenshot({ path: SHOTS + "tags-06-day.png" });
  await words.press("Enter");
  await poll(async () => (await text(`${ROOT}/Roadmap.md`)).includes("Due: 2026-12-20\n"));
  const chipped = await chipTexts();

  // The calendar, by pointer: it opens on the note's day.
  await chip("Due").click();
  const held = await menu().locator(".day-picker-day.is-held").getAttribute("data-testid");
  await menu().locator('[data-testid="day-2026-12-24"]').click();
  await poll(async () => (await text(`${ROOT}/Roadmap.md`)).includes("Due: 2026-12-24\n"));
  // And by keys: ↓ from the words to the day, → a day on, Enter.
  await chip("Due").click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await poll(async () => (await text(`${ROOT}/Roadmap.md`)).includes("Due: 2026-12-25\n"));
  step(
    "a date tag is made as one that takes a day; a note gets a day from words or the calendar, by pointer or keys, written 2026-12-20 and shown Dec 20",
    valuesField === 0 &&
      JSON.stringify((await tagsNow()).at(-1)) === JSON.stringify({ name: "Due", values: [], kind: "date" }) &&
      listed.replace(/\s+/g, " ").trim() === "Due Edit A day" &&
      focused &&
      none.startsWith("No day in that") &&
      said === "Sunday, December 20, 2026" &&
      JSON.stringify(chipped) === JSON.stringify(["Stage Done", "Priority p3", `Due ${short("Dec 20")}`]) &&
      held === "day-2026-12-20" &&
      JSON.stringify(await chipTexts()) === JSON.stringify(["Stage Done", "Priority p3", `Due ${short("Dec 25")}`]),
    JSON.stringify({ chipped, said, none, held, listed, last: (await tagsNow()).at(-1), now: await chipTexts(), valuesField, focused }),
  );

  await page.evaluate((p) => window.__tags.external(p, "---\nStage: Done\nDue: next week\n---\n## Now\n\nTags on notes.\n"), `${ROOT}/Roadmap.md`);
  await poll(async () => JSON.stringify(await chipTexts()) === JSON.stringify(["Stage Done", "Due next week"]));
  const marked = await chip("Due").evaluate((el) => ({ unknown: el.classList.contains("is-unknown"), title: el.title }));
  await page.evaluate((p) => window.__tags.external(p, "---\nStage: Done\nDue: 2026-12-20\n---\n## Now\n\nTags on notes.\n"), `${ROOT}/Roadmap.md`);
  await poll(async () => (await chipTexts()).includes(`Due ${short("Dec 20")}`));
  step("a date tag's line that isn't a day shows marked, with why", marked.unknown && marked.title === "next week isn't a day.", JSON.stringify(marked));

  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+F" : "Control+Shift+F");
  const input = page.locator(".ws-search-input");
  await poll(async () => (await input.count()) === 1);
  const names = () => page.locator(".ws-result-file-name").evaluateAll((els) => els.map((el) => el.innerText));
  await input.fill("due:<2026-12-31");
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Roadmap"]));
  await input.fill('due:>="dec 21 2026"');
  await input.fill("due:>2026-12-20");
  await poll(async () => (await page.locator(".sidebar-message", { hasText: "No results" }).count()) === 1);
  await input.fill("stage:!=done");
  await poll(async () => (await names()).length > 0 && !(await names()).includes("Roadmap"));
  step("search finds the days before or after one, and the notes with another value", true);
  await input.press("Escape");
}

/* 14b — a person tag: made from a note as one that takes a person, which
         the note gets; its chip's menu finds the people, says a name two
         have, and a pick writes the name and files whom it means; search
         for me goes by that, whatever the line says. */
{
  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  await poll(async () => (await chips().count()) === 2);
  await pane().locator('[data-testid="tag-add"]').click();
  await menuItem("New tag…").click();
  const dialog = page.locator('[data-testid="tag-new-dialog"]');
  await dialog.locator('[data-testid="tag-new-name"]').fill("Owner");
  await dialog.locator('[data-testid="tag-new-kind-person"]').click();
  const offered = await dialog.locator('[data-testid="tag-new-person"] option').allTextContents();
  await dialog.locator('[data-testid="tag-new-person"]').selectOption("m-maya");
  await dialog.locator('[data-testid="tag-new-create"]').click();
  await poll(async () => (await chipTexts()).includes("Owner Maya Chen"));
  const made = await text(`${ROOT}/Roadmap.md`);
  const filed = await page.evaluate((p) => window.__tags.doc(p)?.meta ?? "", `${ROOT}/Roadmap.md`);
  await chip("Owner").click();
  await poll(async () => (await menu().locator('[data-testid="tag-person-find"]').count()) === 1);
  await menu().locator('[data-testid="tag-person-find"]').fill("sam");
  const sams = await menu()
    .locator(".tag-menu-item")
    .evaluateAll((els) => els.map((el) => [...el.querySelectorAll(".tag-menu-label, .tag-menu-hint")].map((s) => s.firstChild?.textContent?.trim()).join(" · ")));
  await menu().locator('[data-testid="tag-person-find"]').fill("you");
  await page.keyboard.press("Enter");
  await poll(async () => (await chipTexts()).includes("Owner You"));
  const mine = await page.evaluate((p) => window.__tags.doc(p)?.meta ?? "", `${ROOT}/Roadmap.md`);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+F" : "Control+Shift+F");
  const input = page.locator(".ws-search-input");
  await poll(async () => (await input.count()) === 1);
  const names = () => page.locator(".ws-result-file-name").evaluateAll((els) => els.map((el) => el.innerText));
  await input.fill("owner:me");
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Roadmap"]));
  await input.fill('owner:"maya chen"');
  await poll(async () => (await page.locator(".sidebar-message", { hasText: "No results" }).count()) === 1);
  await input.press("Escape");
  step(
    "a person tag is made as one that takes a person, the note gets one picked, a chip's menu finds people and says a name two have, and search for me goes by whom the line means",
    JSON.stringify(offered) === JSON.stringify(["Nobody yet", "Maya Chen", "Sam Lee", "Sam Lee", "You"]) &&
      made.includes("Owner: Maya Chen\n") &&
      filed.includes('{"t":"person","id":"maya chen","member":"m-maya"}') &&
      JSON.stringify(sams.slice(0, 2)) === JSON.stringify(["Sam Lee · two have this name", "Sam Lee · two have this name"]) &&
      mine.includes('{"t":"person","id":"you","member":"m-you"}') &&
      JSON.stringify((await tagsNow()).at(-1)) === JSON.stringify({ name: "Owner", values: [], kind: "person" }),
    JSON.stringify({ offered, made, filed, sams, mine }),
  );
  // Gone again, for the next walk.
  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  await chip("Owner").click();
  await menuItem("Remove").click();
  await poll(async () => (await chips().count()) === 2);
}

/* 14c — the automatic tags: Settings has a switch for each, all off, so no
         row shows one; switched on, Edited by is a chip of the open note
         nobody sets, saying whom its facts name, an agent too. Info… says
         when it was made and last edited, and by whom; search finds notes
         by them, says when each was edited and by whom, and lists them by
         when they were made. */
{
  const H = 3600 * 1000;
  const now = Date.now();
  await page.evaluate(
    ({ root, now, H }) => {
      window.__tags.facts(`${root}/Roadmap.md`, { created: now - 40 * 24 * H, createdBy: "m-maya", edited: now - 2 * H, editedBy: "a-scout" });
      window.__tags.facts(`${root}/Launch plan.md`, { created: now - 3 * H, createdBy: "m-you", edited: now - H, editedBy: "m-you" });
    },
    { root: ROOT, now, H },
  );
  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  await poll(async () => (await chips().count()) === 2);
  const before = await chipTexts();
  await openTagsPage();
  const switches = page_().locator('[data-testid="tags-auto"] input[type="checkbox"]');
  const offAtFirst = await switches.evaluateAll((els) => els.map((el) => el.checked));
  await page_().locator('[data-testid="tags-auto-editedBy"]').click();
  await poll(async () => (await tagsNow()).some((d) => d.kind === "editedBy"));
  const listedRows = await page_().locator(".tags-page-row .tags-page-name").allInnerTexts();
  await settle(250);
  await page.screenshot({ path: SHOTS + "tags-14c-auto.png" });
  await page.keyboard.press("Escape");
  await poll(async () => (await page_().count()) === 0);
  await poll(async () => (await chipTexts()).includes("Edited by Scout"));
  const autoChip = chip("Edited by");
  const isSpan = await autoChip.evaluate((el) => el.tagName === "SPAN");

  // Info…, from the note's row in the tree.
  await row(`${ROOT}/Roadmap.md`).click({ button: "right" });
  await page.locator(".tree-context-menu button", { hasText: "Info…" }).click();
  const info = page.locator(".info-modal");
  await poll(async () => (await info.count()) === 1);
  const created = await info.locator('[data-testid="info-created"]').innerText();
  const edited = await info.locator('[data-testid="info-edited"]').innerText();
  await settle(250);
  await page.screenshot({ path: SHOTS + "tags-14c-info.png" });
  await page.keyboard.press("Escape");
  await poll(async () => (await info.count()) === 0);

  // Search: by who made it, by when, and in the order they were made.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+F" : "Control+Shift+F");
  const input = page.locator(".ws-search-input");
  await poll(async () => (await input.count()) === 1);
  const names = () => page.locator(".ws-result-file-name").evaluateAll((els) => els.map((el) => el.innerText));
  const lines = () => page.locator(".ws-result-facts").evaluateAll((els) => els.map((el) => el.innerText));
  await input.fill('"created by":"maya chen"');
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Roadmap"]));
  const byMaya = await lines();
  await input.fill("edited:today");
  await poll(async () => JSON.stringify((await names()).sort()) === JSON.stringify(["Launch plan", "Roadmap"]));
  await page.locator(".ws-search-order").selectOption("created-old");
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Roadmap", "Launch plan"]));
  const byCreated = await lines();
  await input.fill('"edited by":scout');
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Roadmap"]));
  await input.fill("created:<today");
  await poll(async () => JSON.stringify(await names()) === JSON.stringify(["Roadmap"]));
  await settle(250);
  await page.screenshot({ path: SHOTS + "tags-14c-search.png" });
  await input.press("Escape");
  const after = await chipTexts();

  step(
    "the automatic tags are off until switched on in Settings; Edited by then shows as a chip nobody sets, Info says when and by whom, and search finds, says and orders by them",
    JSON.stringify(offAtFirst) === JSON.stringify([false, false, false, false]) &&
      before.length === 2 &&
      !listedRows.includes("Edited by") &&
      JSON.stringify(after) === JSON.stringify([...before, "Edited by Scout"]) &&
      isSpan &&
      /by Maya Chen/.test(created) &&
      /2 h ago · by Scout/.test(edited) &&
      JSON.stringify(byMaya) === JSON.stringify(["Edited 2 h ago by Scout"]) &&
      byCreated[1] === "Created 3 h ago by you" &&
      /^Created .+ by Maya Chen$/.test(byCreated[0]) &&
      !byCreated[0].includes("ago"),
    JSON.stringify({ offAtFirst, before, after, listedRows, created, edited, byMaya, byCreated }),
  );
  // Off again, for the next walk.
  await openTagsPage();
  await page_().locator('[data-testid="tags-auto-editedBy"]').click();
  await poll(async () => !(await tagsNow()).some((d) => d.kind === "editedBy"));
  await page.keyboard.press("Escape");
  await poll(async () => (await chips().count()) === 2);
}

/* 15 — a folder that isn't connected has no tags: no chips, no Add tag,
        and Settings' Tags says why. */
{
  await open(`${ROOT}/Roadmap.md`, "Roadmap");
  await poll(async () => (await chips().count()) === 2);
  await page.evaluate(() => window.__tags.disconnect());
  await poll(async () => (await chips().count()) === 0);
  await pane().locator(".doc-title").hover();
  const add = await pane().locator('[data-testid="tag-add"]').count();
  await openTagsPage();
  step(
    "a folder that isn't connected shows no tags and no Add tag, and Settings' Tags says it isn't connected",
    add === 0 &&
      (await pane().locator(".doc-frontmatter-more pre").textContent()).includes("Stage: Done") &&
      (await page_().locator('[data-testid="tags-not-connected"]').count()) === 1 &&
      (await page_().locator('[data-testid="tags-new"]').count()) === 0,
  );
}

step("no page errors along the way", errors.length === 0, errors.join(" | "));

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
