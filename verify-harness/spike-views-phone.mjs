// SPIKE (custom views, never merged): the iPhone's editor page
// (src/ios-editor/) holding the Launch plan note with its view, at a
// phone's width. Checks the markdown is the note's as it is with no view,
// that typing in a card and in a tab lands, and takes a picture.
//
//   ENGINE=chromium|webkit PORT=1420 node verify-harness/spike-views-phone.mjs [shot.png]
import { chromium, webkit } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ENGINE = process.env.ENGINE ?? "chromium";
const ORIGIN = process.env.HARNESS_ORIGIN ?? `http://localhost:${process.env.PORT ?? "1420"}`;
const SHOT = process.argv[2] ?? null;
const here = (f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
const NOTE = here("./views-note.md");
const VIEW = here("./views-note.view");

const browser = await (ENGINE === "webkit" ? webkit : chromium).launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOT ? 2 : 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failed++;
};

async function open(view) {
  await page.addInitScript(() => {
    window.doklinMessages = [];
  });
  await page.goto(`${ORIGIN}/src/ios-editor/index.html`);
  await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"));
  await page.evaluate(
    ({ markdown, view }) =>
      window.doklin.load({
        markdown,
        view,
        base: null,
        meta: null,
        note: "Library/launch.md",
        name: "Launch plan",
        documents: [],
        recent: [],
        workspace: "Acme",
        people: null,
        readers: null,
        shares: {},
        block: null,
        prefix: null,
        naming: false,
        tags: [],
        drive: null,
      }),
    { markdown: NOTE, view },
  );
  await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "loaded"), null, { timeout: 20000 });
  await page.waitForTimeout(500);
}
const markdown = () => page.evaluate(() => window.doklin.markdown().markdown);

await open(null);
const plain = await markdown();
await open(VIEW);
check("the page draws the view", (await page.locator(".ProseMirror.dk-viewed section.level-2").count()) >= 4);
check("its markdown is the note's as it is with no view", (await markdown()) === plain);
check("no message said the note changed on opening it", !(await page.evaluate(() => window.doklinMessages.some((m) => m.kind === "changed" && m.markdown !== window.doklinMessages.find((x) => x.kind === "loaded").markdown))));

const card = page.locator(".ProseMirror section.level-2 > .body p", { hasText: "What has to be true" });
await card.click();
await page.keyboard.press("End");
await page.keyboard.type(" Tapped.");
await page.waitForTimeout(200);
check("typing in a card", (await markdown()).includes("on launch day. Tapped."), (await markdown()).slice(0, 300));

const tab = page.locator(".ProseMirror section.phases section > h3", { hasText: "Test" });
await tab.click();
await page.waitForTimeout(100);
check("a tap on a tab shows it", (await page.evaluate(() => document.querySelector(".ProseMirror section.phases section[data-active] > h3")?.textContent)) === "Test");

const width = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: innerWidth }));
check("nothing is wider than the phone", width.page <= width.view, JSON.stringify(width));

if (SHOT) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOT, fullPage: true });
}
console.log(`\nspike-views-phone (${ENGINE}): ${failed} failed`);
if (errors.length) console.log("PAGE ERRORS\n  " + [...new Set(errors)].slice(0, 6).join("\n  "));
await browser.close();
process.exit(failed ? 1 : 0);
