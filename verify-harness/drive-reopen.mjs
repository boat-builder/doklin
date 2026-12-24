// Drives an editor closed right after it opened, and right after an edit,
// as one is when another note is opened at once: nothing it left to do may
// throw once it is gone. What it proves, in the app's editor (reopen.tsx,
// the Mac's and the browser's) and the iPhone's (src/ios-editor/):
//   - a note of lists closed in the frame it was drawn in, or in the frame
//     an item was added to it, leaves no page error (a list item puts the
//     selection back a frame after it is drawn);
//   - an editor closed within 200ms of an edit leaves no page error (the
//     change report waits that long);
//   - an editor closed as the window changes workspace, and told of it at
//     once, leaves no page error (its view is closed by then);
//   - the last editor still holds the note and takes typing.
// Needs a vite dev server for THIS tree (PORT, default 1420).
//   ENGINE=webkit   run in WebKit (on a Mac)
import { chromium, webkit } from "playwright";
import { existsSync } from "node:fs";

const PORT = process.env.PORT ?? "1420";
const ORIGIN = `http://localhost:${PORT}`;
const WEBKIT = process.env.ENGINE === "webkit";
const MAC = process.platform === "darwin";
const EDITOR = ".ProseMirror";
const ROUNDS = 20;

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : " — " + detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch(existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {});
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });

/** Put the caret at the end of the list item that reads `words`. */
async function endOfItem(page, words) {
  await page.locator(`${EDITOR} li p`).filter({ hasText: words }).first().click();
  await page.keyboard.press(MAC ? "Meta+ArrowRight" : "End");
}

/** A page whose errors are kept: `taken()` gives those since the last call. */
async function pageKeepingErrors(url, init) {
  // One page at a time, in front: a page behind another is drawn no frames.
  const page = await context.newPage();
  await page.bringToFront();
  let errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (init) await page.addInitScript(init);
  await page.goto(url);
  const taken = () => {
    const now = [...new Set(errors)];
    errors = [];
    return now;
  };
  return { page, taken };
}
const none = (name, errors) => step(name, errors.length === 0, errors.join(" | "));

/* ---------- The app's editor (the Mac's and the browser's) ---------- */

/** The note, as the app's editor wrote it once it opened. */
let note = "";

{
  const { page, taken } = await pageKeepingErrors(`${ORIGIN}/verify-harness/reopen.html`);
  await page.waitForFunction(() => window.__opened > 0);
  await sleep(300);
  none("app: a note of lists opens with no error", taken());
  note = await page.evaluate(() => window.__md);

  // Each editor closed as soon as it has drawn the note.
  const first = await page.evaluate(() => window.__opened);
  await page.evaluate((rounds) => {
    let left = rounds;
    window.__afterReady = () => {
      if (left-- > 0) window.__reopen();
      else window.__afterReady = undefined;
    };
    window.__reopen();
  }, ROUNDS);
  await page.waitForFunction((want) => window.__opened >= want, first + ROUNDS + 1, { timeout: 60000 });
  await sleep(600);
  none(`app: a note of lists closed in the frame it was drawn in, ${ROUNDS} times, leaves no error`, taken());

  // An item added and its editor closed in the same frame: the new item
  // puts the selection back a frame later.
  for (let i = 0; i < 5; i++) {
    const opened = await page.evaluate(() => window.__opened);
    await endOfItem(page, "item 3");
    await page.evaluate(() => {
      const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      document.querySelector(".ProseMirror").dispatchEvent(enter);
      window.__reopen();
    });
    await page.waitForFunction((want) => window.__opened > want, opened);
    await sleep(300);
  }
  await sleep(300);
  none("app: an item added and its editor closed in the same frame leaves no error", taken());

  // Each editor closed right after a letter was typed in it.
  for (let i = 0; i < 5; i++) {
    const opened = await page.evaluate(() => window.__opened);
    await page.locator(`${EDITOR} li p`).filter({ hasText: "item 3" }).first().click();
    await page.keyboard.type("x");
    await page.evaluate(() => window.__reopen());
    await page.waitForFunction((want) => window.__opened > want, opened);
  }
  await sleep(600);
  none("app: an editor closed within 200ms of an edit leaves no error", taken());

  // Each editor closed as the window goes to another workspace, which
  // tells every editor in the same turn.
  for (let i = 0; i < 5; i++) {
    const opened = await page.evaluate(() => window.__opened);
    await page.evaluate(() => {
      window.__reopen();
      window.__elsewhere();
    });
    await page.waitForFunction((want) => window.__opened > want, opened);
  }
  await sleep(300);
  none("app: an editor closed as the window changes workspace leaves no error", taken());

  await endOfItem(page, "item 3");
  await page.keyboard.type("!");
  await page.waitForFunction(() => /item 3!/.test(window.__md), null, { timeout: 5000 }).catch(() => {});
  step("app: the last editor holds the note and takes typing", /- item 3!\n/.test(await page.evaluate(() => window.__md)));
  none("app: and leaves no error", taken());
  await page.close();
}

/* ---------- The iPhone's editor ---------- */

{
  const { page, taken } = await pageKeepingErrors(`${ORIGIN}/src/ios-editor/index.html`, () => {
    window.doklinMessages = [];
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "ready"));
  await page.evaluate((markdown) => {
    window.__input = (name) => ({
      markdown,
      base: null,
      meta: null,
      note: `Library/${name}.md`,
      name,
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
    });
    window.__loaded = () => window.doklinMessages.filter((m) => m.kind === "loaded").length;
  }, note);

  // Each note opened as soon as the one before has said it is loaded.
  await page.evaluate((rounds) => {
    let left = rounds;
    const push = window.doklinMessages.push.bind(window.doklinMessages);
    window.doklinMessages.push = (m) => {
      const n = push(m);
      if (m.kind === "loaded" && left-- > 0) window.doklin.load(window.__input(`n${left}`));
      return n;
    };
    window.doklin.load(window.__input("first"));
  }, ROUNDS);
  await page.waitForFunction((want) => window.__loaded() >= want, ROUNDS + 1, { timeout: 60000 });
  await sleep(600);
  none(`iPhone: a note of lists closed in the frame it was drawn in, ${ROUNDS} times, leaves no error`, taken());

  // Each note left right after a letter was typed in it.
  for (let i = 0; i < 5; i++) {
    const loaded = await page.evaluate(() => window.__loaded());
    await page.locator(`${EDITOR} li p`).filter({ hasText: "item 3" }).first().click();
    await page.keyboard.type("x");
    await page.evaluate((i) => window.doklin.load(window.__input(`typed${i}`)), i);
    await page.waitForFunction((want) => window.__loaded() > want, loaded);
  }
  await sleep(600);
  none("iPhone: a note left within 200ms of an edit leaves no error", taken());

  const changed = () => page.evaluate(() => window.doklinMessages.filter((m) => m.kind === "changed").pop()?.markdown ?? "");
  await endOfItem(page, "item 3");
  await page.keyboard.type("!");
  await page.waitForFunction(() => /item 3!/.test(window.doklinMessages.filter((m) => m.kind === "changed").pop()?.markdown ?? ""), null, { timeout: 5000 }).catch(() => {});
  step("iPhone: the last note holds its text and takes typing", /- item 3!\n/.test(await changed()));
  none("iPhone: and leaves no error", taken());
  await page.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
