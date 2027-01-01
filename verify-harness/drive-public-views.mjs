// Drives the public page of a note drawn in its custom view (docs/views.md,
// cloud-worker/src/viewPage.ts) in Chromium, and in WebKit where it is
// installed, against the real worker served by serve-worker.mjs over the
// views workspace (VIEW_SEED_FILES, cloud-worker/test/seed.mjs): the note's
// title in its box and no tags, the view's stylesheet on it, its tabs and
// sections that open and close by pointer and keyboard (the page's views
// module), what is not shown hidden until found, its values on the cells
// and items, the note read whole with scripts off, the page's policy
// refusing nothing, and a note whose view Doklin cannot read, or that has
// none, drawn as a plain page. Run:
//
//   node verify-harness/serve-worker.mjs --no-app --seed views &   # bundles the worker, serves :8787
//   node verify-harness/drive-public-views.mjs
import { chromium, webkit } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const BASE = process.env.BASE || "http://localhost:8787";
const SHOTS = process.env.SHOTS || new URL("./shots-public-views/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function pageIn(from, options = {}) {
  const context = await from.newContext({ viewport: { width: 1200, height: 860 }, ...options });
  // What a page's policy refused, where a step can read it. The driver's own
  // script, so no policy applies to it.
  await context.addInitScript(() => {
    window.__refused = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__refused.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
  return page;
}

/** Whether the words are shown: rendered (not in a box hidden outright or
 *  until found), and their body has room. */
const seen = (p, words) =>
  p.evaluate((words) => {
    const el = [...document.querySelectorAll("#dk-note p")].find((e) => e.textContent.trim() === words);
    if (!el) return null;
    return el.checkVisibility({ visibilityProperty: true }) && el.closest(".body").getBoundingClientRect().height > 0;
  }, words);
/** A section's state, found by its heading's words. */
const sectionOf = (p, heading) =>
  p.evaluate((heading) => {
    const h = [...document.querySelectorAll("#dk-note h1, #dk-note h2, #dk-note h3")].find((e) => e.textContent.trim() === heading);
    const s = h?.parentElement;
    const body = s?.querySelector(":scope > .body");
    return s
      ? {
          active: s.hasAttribute("data-active"),
          open: s.hasAttribute("data-open"),
          hidden: body?.getAttribute("hidden") ?? null,
          expanded: h.getAttribute("aria-expanded"),
          role: h.getAttribute("role"),
        }
      : null;
  }, heading);
const heading = (p, words) => p.locator("#dk-note :is(h2, h3)", { hasText: words }).first();

async function drive(name, from) {
  const say = (what, ok, detail) => step(`${name}: ${what}`, ok, detail);
  const p = await pageIn(from);
  const res = await p.goto(`${BASE}/plan`);
  await p.waitForFunction(() => document.getElementById("dk-note")?.hasAttribute("data-live"), null, { timeout: 8000 });
  await p.evaluate(() => document.fonts.ready);

  const box = await p.evaluate(() => {
    const note = document.getElementById("dk-note");
    const title = note.querySelector(":scope > .title");
    const tags = note.querySelector(":scope > .tags");
    return {
      title: title.textContent,
      role: `${title.getAttribute("role")} ${title.getAttribute("aria-level")}`,
      size: parseFloat(getComputedStyle(title).fontSize),
      tags: getComputedStyle(tags).display,
      headings: document.querySelectorAll("main h1").length,
    };
  });
  say(
    "the note's box opens with its title, the document's name, in the title's look; no tags; no heading above it",
    res.status() === 200 && box.title === "Launch plan" && box.role === "heading 1" && box.size > 28 && box.tags === "none" && box.headings === 0,
    JSON.stringify(box),
  );

  const look = await p.evaluate(() => {
    const build = [...document.querySelectorAll("#dk-note h3")].find((h) => h.textContent === "Build");
    const item = document.querySelector("#dk-note .stats li");
    return { build: getComputedStyle(build).color, item: getComputedStyle(item).fontWeight, faq: getComputedStyle(document.querySelector("#dk-note .faq")).animationName };
  });
  say(
    "the view's stylesheet is on the note, scoped to its box, its animation named for the page",
    look.build === "rgb(200, 0, 0)" && look.item === "600" && look.faq === "dk-note-rise",
    JSON.stringify(look),
  );

  // Tabs: the first shown, the other hidden until found; a press, then a key, picks another.
  const build0 = await sectionOf(p, "Build");
  const test0 = await sectionOf(p, "Test");
  const tabsStart = build0.active && !test0.active && build0.hidden === null && test0.hidden === "until-found" && build0.role === "button" && build0.expanded === "true" && test0.expanded === "false";
  const shownStart = (await seen(p, "Rebuild the first-run screens.")) === true && (await seen(p, "Run it with 200 new workspaces.")) === false;
  const labels = await p.evaluate(() => {
    const [a, b] = [...document.querySelectorAll("#dk-note .plan h3")].map((h) => h.getBoundingClientRect());
    return Math.abs(a.top - b.top) < 2 && b.left > a.right;
  });
  await heading(p, "Test").click();
  const test1 = await sectionOf(p, "Test");
  const build1 = await sectionOf(p, "Build");
  const shownAfter = (await seen(p, "Run it with 200 new workspaces.")) === true && (await seen(p, "Rebuild the first-run screens.")) === false;
  await heading(p, "Build").focus();
  await p.keyboard.press("Enter");
  const build2 = await sectionOf(p, "Build");
  say(
    "tabs: the plan's sections, their headings in a row; the first shown and the other hidden until found; a press, then Enter, picks one",
    tabsStart && shownStart && labels && test1.active && !build1.active && test1.hidden === null && build1.hidden === "until-found" && shownAfter && build2.active,
    JSON.stringify({ build0, test0, labels, test1, build1, build2 }),
  );
  await p.screenshot({ path: `${SHOTS}${name}-01-tabs.png`, fullPage: true });

  // Sections that open and close: the questions start closed; a press opens and closes one; Space opens it.
  const q0 = await sectionOf(p, "Who decides the launch date?");
  const closed0 = (await seen(p, "The product lead.")) === false;
  await heading(p, "Who decides the launch date?").click();
  const q1 = await sectionOf(p, "Who decides the launch date?");
  const open1 = (await seen(p, "The product lead.")) === true;
  await heading(p, "Who decides the launch date?").click();
  const q2 = await sectionOf(p, "Who decides the launch date?");
  await heading(p, "What if the test shows no gain?").focus();
  await p.keyboard.press(" ");
  const q3 = await sectionOf(p, "What if the test shows no gain?");
  const open3 = (await seen(p, "We keep today's flow.")) === true;
  say(
    "toggles: the questions start closed, hidden until found; a press opens and closes one, Space opens another",
    !q0.open && q0.hidden === "until-found" && closed0 && q1.open && q1.hidden === null && open1 && !q2.open && q2.hidden === "until-found" && q3.open && open3,
    JSON.stringify({ q0, q1, q2, q3 }),
  );
  await p.screenshot({ path: `${SHOTS}${name}-02-toggles.png`, fullPage: true });

  // A find in the page lands in what is hidden: the browser fires beforematch on it.
  await p.evaluate(() => {
    const h = [...document.querySelectorAll("#dk-note h3")].find((e) => e.textContent === "Who decides the launch date?");
    h.parentElement.querySelector(":scope > .body").dispatchEvent(new Event("beforematch", { bubbles: true }));
    const t = [...document.querySelectorAll("#dk-note h3")].find((e) => e.textContent === "Test");
    t.parentElement.querySelector(":scope > .body").dispatchEvent(new Event("beforematch", { bubbles: true }));
  });
  const found = { q: await sectionOf(p, "Who decides the launch date?"), t: await sectionOf(p, "Test"), b: await sectionOf(p, "Build") };
  say(
    "a find's hit in a closed section opens it, and in a hidden tab picks that tab",
    found.q.open && found.q.hidden === null && found.t.active && found.t.hidden === null && !found.b.active,
    JSON.stringify(found),
  );

  const values = await p.evaluate(() => {
    const vars = (el) => ["--n", "--max", "--min", "--sum"].map((v) => getComputedStyle(el).getPropertyValue(v).trim()).join(" ");
    const cells = [...document.querySelectorAll("#dk-note .weekly td")];
    const items = [...document.querySelectorAll("#dk-note .stats > li")];
    return {
      cells: cells.map((c) => `${c.dataset.value ?? ""}|${vars(c)}`),
      items: items.map((c) => `${c.dataset.value ?? ""}|${vars(c)}`),
    };
  });
  say(
    "values: each cell of the table's body and each item directly in the list (its first block's words) carries its number and its column's or list's span, or its short words",
    JSON.stringify(values.cells) ===
      JSON.stringify(["One|   ", "120|120 1240 120 1360", "Two|   ", "1,240|1240 1240 120 1360", "Three|   ", "n/a|   "]) &&
      JSON.stringify(values.items) === JSON.stringify(["42%|42 60 42 102", "60%|60 60 42 102", "|   "]),
    JSON.stringify(values),
  );

  const refused = await p.evaluate(() => window.__refused);
  say("the page's policy refuses nothing it asks for: its styles, fonts and three modules", refused.length === 0, JSON.stringify(refused));

  // A phone: the tabs and the note at 390 px.
  const phone = await pageIn(from, { viewport: { width: 390, height: 844 } });
  await phone.goto(`${BASE}/plan`);
  await phone.waitForFunction(() => document.getElementById("dk-note")?.hasAttribute("data-live"), null, { timeout: 8000 });
  const fits = await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  say("on a phone the note fits the column", fits);
  await phone.screenshot({ path: `${SHOTS}${name}-03-phone.png`, fullPage: true });
  await phone.close();

  // Scripts off: nothing can be picked or opened, so the note is read whole.
  const off = await pageIn(from, { javaScriptEnabled: false });
  await off.goto(`${BASE}/plan`);
  const whole = [];
  for (const words of ["Rebuild the first-run screens.", "Run it with 200 new workspaces.", "The product lead.", "We keep today's flow."]) whole.push(await seen(off, words));
  const live = await off.evaluate(() => document.getElementById("dk-note").hasAttribute("data-live"));
  say("with scripts off every tab and section is shown, one after another", whole.every((w) => w === true) && !live, JSON.stringify(whole));
  await off.screenshot({ path: `${SHOTS}${name}-04-scripts-off.png`, fullPage: true });
  await off.close();

  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 480 });
    await p.goto(BASE + "/directory");
    await p.evaluate(() => document.fonts.ready);
    const info = await p.evaluate(() => {
      const cards = document.querySelectorAll(".grid > .card");
      return {
        two: cards.length === 2 && cards[0].offsetTop === cards[1].offsetTop,
        badges: document.querySelectorAll("#highlights .badge").length,
        heading: document.querySelector("small.badge")?.textContent,
        last: document.querySelector("#schedule tbody tr:last-child td:last-child")?.textContent,
        overflow: document.documentElement.scrollWidth > innerWidth,
        refused: window.__refused,
      };
    });
    say("cards, badges, table, scope at " + width, info.two === (width === 1440) && info.badges === 2 &&
      info.heading === "Product directory" && info.last === "Hilltop" && !info.overflow && !info.refused.length, JSON.stringify(info));
    await p.screenshot({ path: SHOTS + name + "-rich-" + width + ".png", fullPage: true });
    await p.locator('#menu a[href="#schedule"]').click();
    await p.waitForTimeout(400);
    say("sticky navigation jumps to the table at " + width, await p.evaluate(() =>
      location.hash === "#schedule" && document.querySelector("#schedule").getBoundingClientRect().top < innerHeight &&
      document.querySelector("#menu").getBoundingClientRect().bottom > 0));
  }

  // A view Doklin cannot read, and no view: a plain page.
  const plain = [];
  for (const slug of ["unread", "plain"]) {
    await p.goto(`${BASE}/${slug}`);
    plain.push(await p.evaluate(() => [!!document.getElementById("dk-note"), document.querySelectorAll("main h1").length, document.querySelectorAll("script").length]));
  }
  say(
    "a note whose view Doklin cannot read, and one with none, are plain pages: a heading, no note box, no module",
    JSON.stringify(plain) === JSON.stringify([[false, 1, 0], [false, 1, 0]]),
    JSON.stringify(plain),
  );
  await p.close();
}

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {},
);
await drive("chromium", browser);
await browser.close();
try {
  const other = await webkit.launch();
  await drive("webkit", other);
  await other.close();
} catch (e) {
  console.log(`SKIP  webkit: not installed here (${String(e.message).split("\n")[0]})`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length === 0 ? 0 : 1);
