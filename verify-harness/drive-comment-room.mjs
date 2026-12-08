// Drives where a note's comment cards stand in the REAL App (split.html boots
// <App/> over an in-memory IPC stub with a /docs workspace), by the rule in
// src/commentsRoom.ts: down a column beside the text while the pane leaves
// the text a width that reads, and in a narrower pane (half a window, a
// small one) over the text, each thread a marker in a lane at the pane's
// edge, the text keeping the column it has with no comments. Then the card
// over the note: opened from its marker or its words, put away by its close
// button, Esc (in the text too), a press elsewhere and its marker again; a
// comment started there; the pane widened, and the zoom changed. Needs the
// repo-root vite dev server (port 1420, or PORT). ENGINE=webkit runs it in
// the engine the apps have; the default is Chromium.
import { chromium, webkit } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? " — " + detail : ""}`);
};
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

async function poll(fn, timeout = 8000, every = 100) {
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
// A step that must become true: a timeout is the step failing, not the run.
async function eventually(name, fn) {
  let seen = "";
  try {
    await poll(async () => {
      const [ok, detail] = await fn();
      seen = JSON.stringify(detail);
      return ok;
    });
    step(name, true);
  } catch {
    step(name, false, seen);
  }
}

const WEBKIT = process.env.ENGINE === "webkit";
const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROMIUM ?? (existsSync(RUNNER_CHROMIUM) ? RUNNER_CHROMIUM : undefined);
const browser = WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => {
  console.log("PAGEERROR:", e.message);
  step("no page error", false, e.message);
});
// A ResizeObserver loop is an error event on the page, which only WebKit
// hands Playwright as a page error: counted here in every engine.
await page.addInitScript(() => {
  window.__loops = 0;
  addEventListener("error", (e) => {
    if (/ResizeObserver loop/.test(e.message)) window.__loops++;
  });
});
const MOD = process.platform === "darwin" ? "Meta" : "Control";
/** The cards' column and the markers' lane (`--comments-gutter`,
 *  `--comments-lane`), the note's side padding (`--doc-side`): App.css and
 *  tokens.css, read from the page. */
let GUTTER, LANE, SIDE;

const filler = (n) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} of the plan, long enough to take a line of its own on the page, and more.`).join("\n\n");
const HEADS = ["Task", "Owner", "Status", "Due", "Area", "Reviewer", "Estimate", "Ticket"];
const TABLE = [`| ${HEADS.join(" | ")} |`, `|${" --- |".repeat(HEADS.length)}`, ...Array.from({ length: 3 }, (_, i) => `| Pricing page copy ${i + 1} | Maya | In review | 12 Dec | Website | Jonas | 2 days | WEB-${200 + i} |`)].join("\n");
const NOTE = `# Plan\n\n{==The first words==}{>>#room1<<} of the plan.\n\n${TABLE}\n\n${filler(3)}\n\nAnd {==later words==}{>>#room2<<} here.\n\n${filler(12)}\n`;
const META =
  `{"t":"mthread","id":"room1","comments":[{"author":"Studio","at":1782900000000,"body":"Are these the words?"}]}\n` +
  `{"t":"mthread","id":"room2","comments":[{"author":"Maya","at":1782900000000,"body":"Later?"},{"author":"Studio","at":1782900000001,"body":"Yes."}]}\n`;

await page.goto(`http://localhost:${process.env.PORT ?? 1420}/verify-harness/split.html`);
await poll(async () => (await page.locator(".milkdown .ProseMirror").count()) === 1);
await page.evaluate(([note, meta]) => {
  window.__fs.set("/docs/third.md", note);
  window.__fs.set("/docs/third.meta.jsonl", meta);
}, [NOTE, META]);
await page.locator('[data-tree-path="/docs/third.md"]').click();
await poll(async () => (await page.locator(".milkdown .dk-table").count()) === 1);
[GUTTER, LANE, SIDE] = await page.evaluate(() => {
  const set = getComputedStyle(document.querySelector(".editor-wrap"));
  return ["--comments-gutter", "--comments-lane", "--doc-side"].map((name) => parseFloat(set.getPropertyValue(name)));
});
const file = () => page.evaluate(() => window.__fs.get("/docs/third.md"));

const LEFT = '.editor-pane[data-side="left"]';
const pane = (side = "left") => page.locator(`.editor-pane[data-side="${side}"] .editor-wrap`);
/** The pane, its note's text column, the title's, what lies in the lane,
 *  the cards, and the wide table's room: all as the page has them. */
const look = (side = "left") =>
  pane(side).evaluate((wrap) => {
    const box = wrap.getBoundingClientRect();
    const pm = wrap.querySelector(".ProseMirror");
    const set = getComputedStyle(pm);
    const at = pm.getBoundingClientRect();
    const text = [at.left + parseFloat(set.paddingLeft), at.right - parseFloat(set.paddingRight)];
    const title = wrap.querySelector(".doc-title");
    const tset = title && getComputedStyle(title);
    const tat = title?.getBoundingClientRect();
    const room = wrap.querySelector(".dk-table-room")?.getBoundingClientRect();
    const anchors = [...wrap.querySelectorAll(".critic-anchor")].map((a) => a.getBoundingClientRect().top);
    return {
      left: box.left,
      right: box.left + wrap.clientWidth,
      beside: wrap.classList.contains("has-comments"),
      lane: wrap.classList.contains("has-comment-lane"),
      text,
      title: title ? [tat.left + parseFloat(tset.paddingLeft), tat.right - parseFloat(tset.paddingRight)] : null,
      markers: [...wrap.querySelectorAll(".comment-marker")].map((m) => m.getBoundingClientRect().toJSON()),
      cards: [...wrap.querySelectorAll(".comment-card")].map((c) => ({ box: c.getBoundingClientRect().toJSON(), text: c.textContent })),
      table: room ? room.right : null,
      anchors,
      active: wrap.querySelectorAll(".critic-anchor-active").length,
    };
  });
const settle = async (ms = 300) => {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.waitForTimeout(ms);
};
/** From now on, what the left pane shows in each frame it changes size in,
 *  read as the page answers its size observers: after the app's own, which
 *  were made first, and before React renders the cards anew. */
const watchFrames = () =>
  pane().evaluate((wrap) => {
    window.__stopFrames?.();
    const frames = (window.__frames = []);
    const sizes = new ResizeObserver(() => {
      const rail = wrap.querySelector(":scope > .comments-rail");
      frames.push({
        lane: wrap.classList.contains("has-comment-lane"),
        beside: wrap.classList.contains("has-comments"),
        over: !!rail?.classList.contains("is-over"),
        shown: !!rail && getComputedStyle(rail).visibility !== "hidden",
      });
    });
    sizes.observe(wrap, { box: "border-box" });
    window.__stopFrames = () => sizes.disconnect();
  });
const framesSeen = () => page.evaluate(() => (window.__stopFrames(), window.__frames));
/** Each frame shows the cards where the pane says they stand, or none. */
const inPlace = (frames) => frames.every((f) => !f.shown || f.lane === f.over);
const marker = (n) => pane().locator(".comment-marker").nth(n);
const cards = () => pane().locator(".comment-card");
const words = (text) => pane().locator(".ProseMirror .critic-anchor", { hasText: text });

/* ---------- A pane with the room: the cards' column ---------- */

await settle(400);
let at = await look();
step(
  "a wide pane: the cards stand down their column, and the text keeps a width that reads beside it",
  at.beside && !at.lane && at.cards.length === 2 && at.markers.length === 0 && near(at.text[1], at.right - GUTTER - SIDE, 1) && at.text[1] - at.text[0] >= 0.6 * 680,
  JSON.stringify(at),
);

/* ---------- Half a window: over the text ---------- */

await watchFrames();
await page.locator(".split-toggle").click();
await poll(async () => (await page.locator(".editor-pane").count()) === 2);
await settle(500);
let frames = await framesSeen();
step("the frame the pane narrows, no card stands where it no longer belongs", frames.some((f) => f.lane) && inPlace(frames), JSON.stringify(frames));
at = await look();
step(
  "split: the note's text keeps the column it has with no comments, and no column takes the pane",
  at.lane && !at.beside && at.cards.length === 0 && near(at.text[0], at.left + SIDE, 1) && near(at.text[1], at.right - SIDE, 1),
  JSON.stringify(at),
);
step("and the title stands over the text, as ever", !!at.title && near(at.title[0], at.text[0], 1) && near(at.title[1], at.text[1], 1), JSON.stringify([at.title, at.text]));
step(
  "each thread is a marker in the lane at the pane's edge, level with its words",
  at.markers.length === 2 && at.markers.every((m, i) => m.left >= at.right - LANE && m.right <= at.right && near(m.top, at.anchors[i], 6)),
  JSON.stringify([at.markers, at.anchors, at.right]),
);
step("a wide table stops short of the lane, as it stops short of the column", at.table !== null && at.table <= at.right - LANE - 20, JSON.stringify([at.table, at.right]));
await page.screenshot({ path: `${SHOTS}/comment-room-split.png` });

await marker(1).click();
await eventually("its marker opens a thread's card over the text, under the marker, beside the lane", async () => {
  const now = await look();
  const [c, m] = [now.cards[0]?.box, now.markers[1]];
  return [now.cards.length === 1 && now.cards[0].text.includes("Later?") && now.cards[0].text.includes("Yes.") && c.top >= m.bottom && c.top <= m.bottom + 12 && near(c.right, now.right - LANE, 1) && now.active > 0, now];
});
await page.screenshot({ path: `${SHOTS}/comment-room-open.png` });
await page.keyboard.press("Escape");
await eventually("Esc puts it away", async () => [(await cards().count()) === 0, await cards().count()]);

await words("The first words").click();
await eventually("a click on commented words opens their card", async () => [(await cards().count()) === 1 && (await cards().textContent()).includes("Are these the words?"), await cards().count()]);
await page.keyboard.press("Escape");
await eventually("Esc with the caret in the text puts it away too", async () => [(await cards().count()) === 0, await cards().count()]);

await words("The first words").click();
await poll(async () => (await cards().count()) === 1);
await words("later words").click();
await eventually("a click on other commented words opens theirs in its place", async () => [(await cards().count()) === 1 && (await cards().textContent()).includes("Later?"), await cards().allTextContents()]);
await pane().locator(".ProseMirror p", { hasText: "Paragraph 2" }).first().click();
await eventually("a click elsewhere in the text puts it away", async () => [(await cards().count()) === 0, await cards().count()]);

await marker(0).click();
await poll(async () => (await cards().count()) === 1);
await pane().locator(".comment-card-close").click();
await eventually("its close button puts it away", async () => [(await cards().count()) === 0, await cards().count()]);
await marker(0).click();
await poll(async () => (await cards().count()) === 1);
await marker(0).click();
await eventually("and its marker pressed again", async () => [(await cards().count()) === 0, await cards().count()]);
await marker(0).click();
await poll(async () => (await cards().count()) === 1);
await page.locator(".sidebar").click({ position: { x: 100, y: 400 } });
await eventually("and a press outside the note", async () => [(await cards().count()) === 0, await cards().count()]);

// A reply written over the text, posted, is the thread's.
await marker(0).click();
await poll(async () => (await cards().count()) === 1);
await pane().locator(".comment-card .comment-input").click();
await page.keyboard.type("A reply over the text");
await page.keyboard.press("Enter");
await poll(async () => (await page.evaluate(() => window.__fs.get("/docs/third.meta.jsonl")))?.includes("A reply over the text"));
step("a reply written in the card is the thread's", (await cards().textContent()).includes("A reply over the text"));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await poll(async () => (await cards().count()) === 0);

// A comment started over the text: its card opens under its new marker.
await pane().locator(".ProseMirror p", { hasText: "Paragraph 3" }).first().evaluate((p) => {
  const text = p.firstChild;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, "Paragraph 3".length);
  p.closest(".ProseMirror").focus();
  getSelection().removeAllRanges();
  getSelection().addRange(range);
});
await page.mouse.up();
const commentButton = pane().locator(".milkdown-toolbar .toolbar-item").last();
await poll(() => commentButton.isVisible());
await commentButton.click();
await poll(async () => (await pane().locator(".comment-card.is-active textarea").count()) === 1);
await page.keyboard.type("Started in half a window");
await page.keyboard.press("Enter");
await poll(async () => (await file()).includes("{==Paragraph 3==}"));
await eventually("a comment started over the text has its marker, and its card under it", async () => {
  const now = await look();
  const words = await pane().locator(".ProseMirror .critic-anchor").evaluateAll((all) => all.map((a) => a.textContent));
  const at = words.indexOf("Paragraph 3");
  const own = now.markers[at];
  return [now.markers.length === 3 && !!own && near(own.top, now.anchors[at], 6) && now.cards.length === 1 && now.cards[0].text.includes("Started in half a window") && now.cards[0].box.top >= own.bottom, { words, now }];
});
await page.keyboard.press("Escape");
await poll(async () => (await cards().count()) === 0);

/* ---------- The pane widened, the zoom changed ---------- */

// A wider window, and the divider dragged right: the left pane has the
// room for the cards' column beside text that reads.
await page.setViewportSize({ width: 1600, height: 800 });
await settle(300);
const divider = await page.locator(".split-divider").boundingBox();
await watchFrames();
await page.mouse.move(divider.x + divider.width / 2, divider.y + 200);
await page.mouse.down();
await page.mouse.move(divider.x + 400, divider.y + 200, { steps: 12 });
await page.mouse.up();
await settle(400);
frames = await framesSeen();
step("the frame the pane widens past the line, no card stands where it no longer belongs", frames.some((f) => f.beside) && inPlace(frames), JSON.stringify(frames));
at = await look();
step(
  "the pane widened past the room the column needs: the cards stand beside the text again",
  at.beside && !at.lane && at.markers.length === 0 && at.cards.length === 3 && at.text[1] - at.text[0] >= 0.6 * 680 && near(at.text[1], at.right - GUTTER - SIDE, 1),
  JSON.stringify(at),
);
// Zoomed in step by step, the column stands beside the text while the
// pane holds it and text of 60% of the zoomed measure, and then the cards
// lie over the text.
const width = await pane().evaluate((wrap) => wrap.offsetWidth);
const seen = [];
for (let i = 0; i < 4; i++) {
  await page.keyboard.press(`${MOD}+Equal`);
  await settle(250);
  const zoom = parseFloat(await page.evaluate(() => document.documentElement.style.getPropertyValue("--doc-zoom")));
  at = await look();
  seen.push({ zoom, beside: at.beside, lane: at.lane, wants: width >= GUTTER + 2 * SIDE + 0.6 * 680 * zoom });
}
step(
  "zoomed in, the cards stand beside the text while the pane has the room for both, and then over it",
  seen.every((s) => s.beside === s.wants && s.lane === !s.wants) && seen.some((s) => s.beside) && seen.some((s) => s.lane),
  JSON.stringify({ width, seen }),
);
await page.keyboard.press(`${MOD}+Digit0`);
await settle(400);
at = await look();
step("and at its own size again, beside it", at.beside && !at.lane && at.cards.length === 3, JSON.stringify(at));

/* ---------- Hidden ---------- */

await page.setViewportSize({ width: 1280, height: 800 });
await settle(400);
at = await look();
step("a narrow pane again: over the text", at.lane && at.markers.length === 3, JSON.stringify(at));
await page.locator(".comments-toggle").click();
await settle(300);
at = await look();
step(
  "comments hidden: no lane, no markers, and the text as ever",
  !at.lane && !at.beside && at.markers.length === 0 && near(at.text[1] - at.text[0], Math.min(680, at.right - at.left - 2 * SIDE), 1) && near(at.title[1], at.text[1], 1),
  JSON.stringify(at),
);

const loops = await page.evaluate(() => window.__loops);
step("no ResizeObserver loop at any switch (a card that left still watched)", loops === 0, `${loops} loop errors`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
