// Drives the Cloud window's Integrations page in Chromium (cloud.html boots
// the REAL <App/> over an IPC stub whose domain keeps connections as real
// state): the list with its cards; a service's page before it is
// connected; the three steps, a key refused and then taken, the folder with
// who can open it, the webhook's two fields copied, a call signed with
// another secret, and the page moving on by itself when the right one
// arrives; the connected page's folder, private meetings, key and webhook;
// what waited brought in, one a request; a recent meeting opened; a
// connection that stopped, which the rail and its notification lead to, and
// put right; disconnecting; and what an owner sees of the others'. Then the
// same of a service that is signed in to and asked for what is new, Granola,
// and of going over to its API key, which makes its own webhook, and back.
// What the page says is held in integrations.test.mjs; the worker's side in
// cloud-worker/test/run.mjs.
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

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

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
const page = await context.newPage();
page.setDefaultTimeout(5000);
page.on("pageerror", (e) => step("no page error", false, e.message));

const tid = (name) => page.locator(`[data-testid="${name}"]`);
const text = async (name) => (await tid(name).textContent()).replace(/\s+/g, " ").trim();
const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((k) => k.cmd === c), cmd);
const lastCall = async (cmd) => (await calls(cmd)).at(-1);
const shows = (name) => poll(async () => (await tid(name).count()) === 1);
const gone = (name) => poll(async () => (await tid(name).count()) === 0);
const badge = async () => ((await tid("integration-head").locator('[data-testid="integration-badge"]').count()) ? text("integration-badge") : null);
const shot = (name) => page.locator(".cloud-window").screenshot({ path: `${SHOTS}integrations-${name}.png` });
const folderRows = () =>
  tid("folders")
    .locator("li")
    .evaluateAll((rows) => rows.map((r) => r.textContent + (r.getAttribute("aria-selected") === "true" ? " *" : "")));
const chooseFolder = (name) => tid("folders").locator("li button", { hasText: name }).first().click();
const patchMine = (patch) =>
  page.evaluate((p) => {
    const at = window.__cloud.integrations;
    at.connections = at.connections.map((c) => ({ ...c, ...p }));
  }, patch);
const openCloud = async () => {
  await page.locator(".settings-fab").click();
  await tid("settings-cloud").click();
  await shows("cloud-page-title");
};
const closeCloud = async () => {
  await page.keyboard.press("Escape");
  await poll(async () => (await page.locator(".cloud-window").count()) === 0);
};

await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html?sections`);
await poll(async () => (await tid("bell").count()) === 1);

/* 1 — the rail's Integrations, and the list: a card a service. */
await openCloud();
await tid("cloud-page-integrations").click();
await shows("integration-fireflies");
const card = await text("integration-fireflies");
const other = await text("integration-granola");
const logo = (id) => tid(`integration-${id}`).locator("img").evaluate((img) => img.complete && img.naturalWidth > 0);
step(
  "Integrations is in the rail with no count; its page says what it is for and has a card each for Fireflies and Granola, with Connect",
  (await text("cloud-page-title")) === "Integrations" &&
    (await text("cloud-page-integrations")) === "Integrations" &&
    (await page.locator(".cloud-page-head").textContent()).includes("Connect the tools you use, and what they make arrives in Notes as notes.") &&
    card === "FirefliesEvery meeting you organise, as a note with its summary, action items and transcript.MeetingsConnect" &&
    other === "GranolaEvery meeting you record, as a note with the summary Granola wrote.MeetingsConnect" &&
    (await logo("fireflies")) &&
    (await logo("granola")),
  `${card} ~ ${other}`,
);
await shot("01-list");

/* 2 — the service's own page. */
await tid("integration-open-fireflies").click();
await shows("integration-about");
const about = await text("integration-about");
step(
  "Fireflies' page: its name, what it brings in and where, what it may do, no badge, and Connect",
  (await text("cloud-page-title")) === "Fireflies" &&
    (await badge()) === null &&
    about.includes("Fireflies sends it here. In Notes it becomes an ordinary note") &&
    about.includes("Private meetings stay out") &&
    about.includes("It changes nothing there.") &&
    (await text("integration-connect")) === "Connect" &&
    (await tid("integration-disconnect").count()) === 0,
);
await shot("02-about");

/* 3 — the first step: a key refused, then taken. */
await tid("integration-connect").click();
await shows("integration-step-key");
await shot("03-key");
// Dots, in a field no browser takes for a password's.
const hidden = await tid("integration-key").evaluate((field) => field.type === "text" && getComputedStyle(field).webkitTextSecurity === "disc");
const asleep = await tid("integration-key-save").isDisabled();
await tid("integration-get-key").click();
const keyPage = await page.evaluate(() => window.__opened?.at(-1));
await tid("integration-key").fill("bad");
await tid("integration-key-save").click();
await shows("integration-key-error");
const refusedKey = await text("integration-key-error");
await tid("integration-key").fill("  ff-key-1  ");
await tid("integration-key").press("Enter");
await shows("integration-step-folder");
step(
  "step 1: the key's field hides it, a refused one says why and stays, until another is typed, which is taken with Enter and named by its account",
  hidden &&
    asleep &&
    refusedKey === "Fireflies doesn’t accept that API key. Copy it again, whole." &&
    (await text("integration-step-1")).startsWith("Ada Park’s Fireflies account") &&
    (await tid("integration-key").count()) === 0,
  `${keyPage ?? "(no address seen)"}`,
);

/* 4 — the folder: My files / Meetings offered, who opens each, a new one by name. */
const offered = await poll(async () => {
  const rows = await folderRows();
  return rows.length > 3 ? rows : null;
});
await shot("04-folder");
await tid("folder-find").fill("library/calls");
const made = await folderRows();
await tid("folder-find").fill("found");
const found = await folderRows();
const into = await text("integration-folder-into");
await chooseFolder("Founders / Deals");
await tid("integration-folder-save").click();
await shows("integration-step-webhook");
const chosen = (await lastCall("cloud_integration_change")).args.change;
step(
  "step 2: My files / Meetings is offered, new and only yours; typing finds folders or names a new one, each with who opens it, and the one chosen is still said; private meetings stay off",
  offered[0] === "My files / Meetings · newOnly you *" &&
    made.join("|") === "Library / calls · newEveryone in Notes" &&
    found.join("|") === "FoundersYou and 1 other|Founders / DealsYou and 1 other|My files / found · newOnly you" &&
    into === "Into My files / Meetings" &&
    chosen.folder.space === "s-founders" &&
    chosen.folder.dir === "Deals" &&
    chosen.private === false &&
    chosen.zone === (await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)),
  `${offered[0]} ~ ${made.join("|")} ~ ${found.join("|")} ~ ${JSON.stringify(chosen)}`,
);

/* 5 — the webhook: two fields to copy, a wrong secret said, and the page
   moving on by itself. */
await poll(async () => (await tid("integration-url").inputValue()) !== "");
await shot("05-webhook");
await tid("integration-copy-url").click();
const url = await poll(async () => {
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  return copied.startsWith("https://notes") ? copied : null;
});
await tid("integration-copy-secret").click();
const secret = await poll(async () => {
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  return copied === url ? null : copied;
});
const waits = await text("integration-waiting");
await patchMine({ unsigned: true });
await poll(async () => (await text("integration-waiting")).includes("signed with another secret"));
await shot("06-webhook-wrong-secret");
await page.evaluate(() => window.__cloud.integrations.hear("fireflies"));
await shows("integration-recent");
const asked = (await calls("cloud_integrations")).length;
await new Promise((r) => setTimeout(r, 3600));
step(
  "step 3: URL and signing secret copy; a call with another secret is said; the right one brings the connected page by itself, and the asking stops",
  url === "https://notes.example.com/hooks/k7Qm2xV9tR4c" &&
    secret === "9f2c71e08ab44d5e" &&
    waits.startsWith("Waiting for Fireflies’ test…") &&
    (await badge()) === "Connected" &&
    (await tid("integration-steps").count()) === 0 &&
    (await text("cloud-page-integrations")) === "Integrations1" &&
    (await calls("cloud_integrations")).length === asked,
  waits,
);

/* 6 — the connected page: its folder and private meetings change at once. */
const before = await text("integration-folder");
await tid("integration-folder-change").click();
await tid("folder-find").fill("library/meet");
await chooseFolder("Library / meet");
await poll(async () => (await text("integration-folder")).includes("Library / meet"));
const after = await text("integration-folder");
await tid("integration-private").click();
await poll(async () => (await tid("integration-private").getAttribute("aria-checked")) === "true");
step(
  "connected: the folder says who can open it, and changes; private meetings is a switch",
  before === "FolderYou and 1 other can open it.Founders / Deals" &&
    after === "FolderEveryone in Notes can open it.Library / meet" &&
    (await lastCall("cloud_integration_change")).args.change.private === true &&
    !("folder" in (await lastCall("cloud_integration_change")).args.change),
  `${before} ~ ${after}`,
);
await tid("integration-webhook-show").click();
await poll(async () => (await tid("integration-url").inputValue()) === url);
await shot("07-connected-webhook");
await tid("integration-webhook-show").click();
await gone("integration-url");

/* 7 — two wait: opening the page again brings them in, one a request, and a
   recent one opens. */
await closeCloud();
const HOUR = 3_600_000;
await page.evaluate((hour) => {
  const at = window.__cloud.integrations;
  const now = Date.now();
  const left = { state: "left", why: "private", title: null, at: now - 26 * hour };
  at.connections = at.connections.map((c) => ({
    ...c,
    waiting: 2,
    recent: [{ state: "waiting", title: "Weekly sync", at: now }, { state: "waiting", why: "summary", title: null, at: now }, left],
  }));
  at.coming = [
    { state: "in", title: "2026-12-23 Weekly sync", at: now, note: { space: "s-founders", file: "f-000000000001" } },
    { state: "in", title: "2026-12-23 Pricing review", at: now, note: { space: "", file: "f-000000000002" } },
  ];
  window.__cloud.linked = { "f-000000000001": "/docs/Founders/cap-table.md" };
}, HOUR);
await openCloud();
await tid("cloud-page-integrations").click();
await shows("integration-go-fireflies");
const manage = await text("integration-go-fireflies");
const quiet = (await calls("cloud_integration_catch_up")).length;
await tid("integration-go-fireflies").click();
await poll(async () => (await calls("cloud_integration_catch_up")).length === 2);
await poll(async () => (await text("integration-recent")).includes("Pricing review"));
await new Promise((r) => setTimeout(r, 300));
const recent = await tid("integration-item").evaluateAll((rows) => rows.map((r) => r.textContent.replace(/\d\d:\d\d.*?(?=Open|$)/, "")));
await shot("08-connected");
step(
  "Manage opens the connected page; what waits is brought in there, one a request and no more; the recent meetings say what each became",
  manage === "Manage" &&
    quiet === 0 &&
    (await calls("cloud_integration_catch_up")).length === 2 &&
    recent.length === 3 &&
    recent[0].startsWith("2026-12-23 Weekly syncToday") &&
    recent[0].endsWith("Open") &&
    recent[2].startsWith("A private meeting, left out") &&
    !recent[2].endsWith("Open"),
  recent.join(" | "),
);
await tid("integration-item-open").nth(1).click();
await poll(async () => (await page.locator(".toast .toast-text").count()) === 1);
const notYet = await page.locator(".toast .toast-text").textContent();
const closedByOpen = (await page.locator(".cloud-window").count()) === 0;
await openCloud();
await tid("cloud-page-integrations").click();
await tid("integration-open-fireflies").click();
await tid("integration-item-open").first().click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").textContent()) === "cap-table");
step(
  "Open closes the window and opens the note by its link; one not on this Mac yet says so",
  closedByOpen && notYet === "That page isn't on this Mac yet. It will be in a moment.",
  notYet,
);

/* 8 — the key stopped working: the notification leads to the page, the rail
   says Fix, and a new key puts it right. */
await patchMine({ trouble: "key", troubleAt: Date.now() - 60_000 });
await page.evaluate((hour) => {
  window.__told = [
    { id: "n-1", kind: "integration", actor: "x-fireflies", by: "Fireflies", text: "Fireflies no longer accepts your API key", name: null, path: null, dir: false, section: null, library: false, at: Date.now() - hour, read: false },
  ];
}, HOUR);
await tid("bell").click();
await poll(async () => (await tid("notification").count()) === 1);
const toldLine = (await tid("notification").textContent()).trim();
await tid("notification").click();
await shows("integration-trouble");
await poll(async () => (await badge()) === "Needs a new key");
const trouble = await text("integration-trouble");
await shot("09-trouble");
const rail = await text("cloud-page-integrations");
await tid("integration-fix").click();
await tid("integration-key").fill("ff-key-2");
await tid("integration-key-save").click();
await gone("integration-trouble");
step(
  "a key that stopped: its notification opens this page, which says since when and has the one button; a new key ends it",
  toldLine.includes("Fireflies no longer accepts your API key") &&
    trouble.includes("Fireflies no longer accepts your API key") &&
    trouble.includes("Notes stopped arriving") &&
    trouble.endsWith("Update key") &&
    rail === "IntegrationsFix" &&
    (await badge()) === "Connected" &&
    (await lastCall("cloud_notifications_read")).args.ids.join() === "n-1",
  `${toldLine} ~ ${trouble}`,
);

/* 9 — disconnecting asks first; an owner sees the others' and can end one. */
await page.evaluate(() => {
  window.__cloud.integrations.others = [
    { service: "fireflies", member: "m-bob", madeAt: 1, folder: { space: "", dir: "Sales/Calls" } },
    { service: "fireflies", member: "m-gone", madeAt: 2, folder: null, hidden: true },
  ];
});
await tid("integration-disconnect").click();
await shows("integration-leave");
await shot("10-disconnect");
await tid("integration-leave-yes").click();
await shows("integration-others");
await poll(async () => (await text("integration-others")).includes("Bob"));
const others = await text("integration-others");
await shot("11-owner");
await tid("integration-other-disconnect-m-gone").click();
await tid("integration-other-yes-m-gone").click();
await gone("integration-other-m-gone");
const removes = (await calls("cloud_integration_remove")).map((c) => c.args.memberId);
step(
  "Disconnect asks, then the page is as before it was connected; the others' accounts are listed with their folder or that it can't be opened, and one is ended",
  (await badge()) === null &&
    (await tid("integration-about").count()) === 1 &&
    others.includes("Connected by others in Notes") &&
    others.includes("BobLibrary / Sales / Calls") &&
    others.includes("Dana OldA folder you can’t open") &&
    removes.length === 2 &&
    removes[0] === null &&
    removes[1] === "m-gone",
  others,
);

/* 10 — one half made: Not finished, and Continue goes on where it stopped. */
await tid("integration-connect").click();
await tid("integration-key").fill("ff-key-3");
await tid("integration-key-save").click();
await shows("integration-step-folder");
await tid("integration-back").click();
await shows("integration-about");
const half = await badge();
const goOn = await text("integration-connect");
await tid("integration-connect").click();
await shows("integration-step-folder");
await tid("integration-change-account").click();
await shows("integration-step-key");
step(
  "a connection left half made says Not finished, Continue goes on at the step it stopped at, and a done step opens again",
  half === "Not finished" && goOn === "Continue" && (await tid("integration-step-folder").count()) === 0,
  `${half} · ${goOn}`,
);
await closeCloud();

/* 11 — dark, and narrow. */
await page.evaluate(() => {
  window.__cloud.integrations.hear("fireflies");
  window.__cloud.integrations.connections = window.__cloud.integrations.connections.map((c) => ({ ...c, folder: { space: "", dir: "Meetings" } }));
  document.documentElement.dataset.theme = "dark";
});
await openCloud();
await tid("cloud-page-integrations").click();
await shot("12-list-connected-dark");
await tid("integration-open-fireflies").click();
await shows("integration-recent");
await shot("13-connected-dark");
await page.setViewportSize({ width: 640, height: 860 });
await shot("14-connected-narrow");
const wide = await page.locator(".cloud-page-scroll").evaluate((el) => el.scrollWidth - el.clientWidth);
const inSight = () =>
  tid("cloud-page-integrations").evaluate((el) => {
    const [tab, rail] = [el, el.closest(".cloud-rail")].map((e) => e.getBoundingClientRect());
    return tab.left >= rail.left - 1 && tab.right <= rail.right + 1;
  });
// The window at the size a new one opens at: all of it on the screen, and
// the gear's menu under the title bar, open at its end.
await page.setViewportSize({ width: 960, height: 720 });
const whole = await page.locator(".cloud-window").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight);
await closeCloud();
await page.locator(".settings-fab").click();
const menu = await page.locator(".settings-popover").evaluate((el) => {
  const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h"));
  return { under: el.getBoundingClientRect().top >= bar, atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 1 };
});
step("a new window's size: the Cloud window is all on the screen, and the gear's menu stays under the title bar, open at its end", whole && menu.under && menu.atEnd, JSON.stringify({ whole, ...menu }));
// Every point across the menu is the menu's, where the sidebar's edge is too.
const covered = await page.locator(".settings-popover").evaluate((el) => {
  const box = el.getBoundingClientRect();
  const y = el.querySelector(".settings-tiles").getBoundingClientRect().top + 12;
  const over = [];
  for (let x = Math.ceil(box.left) + 1; x < box.right - 1; x += 1) if (!el.contains(document.elementFromPoint(x, y))) over.push(x);
  return over;
});
step("nothing lies over the gear's menu, the sidebar's edge least of all", covered.length === 0, JSON.stringify(covered));
await tid("settings-cloud").click();
await tid("cloud-page-integrations").click();
await page.setViewportSize({ width: 640, height: 860 });
const kept = await poll(inSight);
await page.setViewportSize({ width: 480, height: 860 });
const keptNarrower = await poll(inSight);
step("narrow: nothing runs out sideways, and the rail keeps the page it is on in sight", wide <= 0 && kept && keptNarrower, `${wide}px`);

/* 12 — Granola: signed in to on its own page, which this one waits for. */
await closeCloud();
await page.setViewportSize({ width: 1280, height: 860 });
await page.evaluate(() => {
  document.documentElement.dataset.theme = "light";
});
await openCloud();
await tid("cloud-page-integrations").click();
await tid("integration-open-granola").click();
await shows("integration-about");
const granolaAbout = await text("integration-about");
await shot("15-granola-about");
await tid("integration-connect").click();
await shows("integration-step-sign-in");
const head = await text("integration-head");
const offer = await text("integration-step-1");
await tid("integration-way-key").click();
await shows("integration-step-key");
await shot("15-granola-key");
const keyStep = await text("integration-step-1");
await tid("integration-get-key").click();
const granolaKeys = await page.evaluate(() => window.__opened?.at(-1));
await tid("integration-way-signin").click();
await shows("integration-step-sign-in");
await tid("integration-sign-in").click();
await shows("integration-signing-in");
const openedPages = () => page.evaluate(() => window.__opened ?? []);
const opened = (await openedPages()).at(-1);
const again = await text("integration-sign-in");
await shot("16-granola-signing-in");
await page.evaluate(() => window.__cloud.integrations.signedIn("granola"));
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
await poll(async () => (await tid("integration-step-folder").count()) === 1, 1500);
const signedStep = await text("integration-step-1");
await shot("17-granola-folder");
step(
  "Granola: its page says what arrives and that a free account will do; its first step signs in, or takes an API key and says what that gives; Sign in opens its own page, the step waits, and moves on at once when its person is back",
  granolaAbout.includes("Notes in Granola") &&
    granolaAbout.includes("Doklin fetches it at its next check, or at once with an API key. In Notes it becomes an ordinary note") &&
    granolaAbout.includes("A free one will do.") &&
    head.includes("Two steps, about a minute.") &&
    offer.includes("On a Business or Enterprise plan, an API key brings each meeting in as soon as Granola has written it up, with its transcript. Use an API key") &&
    keyStep.includes("Paste your API key") &&
    keyStep.endsWith("Sign in to Granola instead") &&
    granolaKeys.startsWith("https://grano.la/app?path=") &&
    opened === "https://granola.example/sign-in?state=1" &&
    again === "Open the page again" &&
    signedStep === "ada@example.com’s Granola accountUse an API key" &&
    (await tid("integration-step-3").count()) === 0 &&
    (await tid("integration-key").count()) === 0,
  `${head} ~ ${offer} ~ ${keyStep} ~ ${opened} ~ ${signedStep}`,
);

/* 13 — its folder, then the connected page: how often, now, which of its
   folders, and what was typed. */
await tid("integration-typed").click();
await tid("integration-folder-save").click();
await shows("integration-recent");
const first = (await lastCall("cloud_integration_change")).args.change;
const checksBefore = await text("integration-checks");
const none = await text("integration-recent");
await page.evaluate(() => {
  const now = Date.now();
  window.__cloud.integrations.coming = ["Weekly sync", "Pricing review", "Standup"].map((title, i) => ({ state: "in", title: `2026-12-24 ${title}`, at: now, note: { space: "", file: `f-00000000001${i}` } }));
});
const askedBefore = (await calls("cloud_integration_catch_up")).length;
await tid("integration-check").click();
const checkingWords = await text("integration-check");
await poll(async () => (await tid("integration-item-open").count()) === 3);
await poll(async () => (await text("integration-check")) === "Check now");
const askedTimes = (await calls("cloud_integration_catch_up")).length - askedBefore;
const checksAfter = (await text("integration-checks")).replace(/today at .*?\. /, "today at TIME. ");
await tid("integration-every").selectOption("1440");
await poll(async () => (await text("integration-checks")).includes("in about 24 hours"));
await tid("integration-only-change").click();
await shows("integration-only-folders");
const ticks = () => tid("integration-only-folders").locator("label").evaluateAll((rows) => rows.map((r) => `${r.textContent}${r.querySelector("input").checked ? " *" : ""}`).join("|"));
const allTicked = await ticks();
await tid("integration-only-folders").locator("label", { hasText: "Sales" }).click();
await poll(async () => (await ticks()) === "All meetings|Sales *|Standup");
await tid("integration-only-folders").locator("label", { hasText: "Standup" }).click();
await poll(async () => (await text("integration-only-change")) === "2 folders");
await shot("18-granola-connected");
const limited = (await lastCall("cloud_integration_change")).args.change;
await tid("integration-only-folders").locator("label", { hasText: "All meetings" }).click();
await poll(async () => (await text("integration-only-change")) === "All meetings");
step(
  "connected: what is typed is chosen with the folder; Check now brings in all that is new, one a request, and says when; how often and which Granola folders are kept as they are set; there is no webhook and no key",
  first.typed === true &&
    !("private" in first) &&
    first.folder.dir === "Meetings" &&
    checksBefore.includes("The first check is in a few minutes.") &&
    none.includes("The next meeting you record is a note here at the first check") &&
    checkingWords === "Checking…" &&
    askedTimes === 3 &&
    checksAfter.includes("Last checked today at TIME. The next check is in about 3 hours.") &&
    allTicked === "All meetings *|Sales|Standup" &&
    JSON.stringify(limited.only) === '[{"id":"fol_1","name":"Sales"},{"id":"fol_2","name":"Standup"}]' &&
    (await tid("integration-webhook").count()) === 0 &&
    (await tid("integration-update-key").count()) === 0 &&
    (await tid("integration-typed").getAttribute("aria-checked")) === "true",
  `${checksBefore} ~ ${checksAfter} ~ ${askedTimes} asked`,
);

/* 13a — the page left open: what a check of the domain's own brings in is
   there by itself, and at once when its person comes back to the window. */
const arrives = (title) =>
  page.evaluate((t) => {
    const at = window.__cloud.integrations;
    at.connections = at.connections.map((c) => (c.service === "granola" ? { ...c, recent: [{ state: "in", title: t, at: Date.now(), note: { space: "", file: "f-000000000020" } }, ...c.recent] } : c));
  }, title);
const recentNow = async () => (await text("integration-recent")).replace(/\s+/g, " ");
await arrives("Arrived meanwhile");
const early = (await recentNow()).includes("Arrived meanwhile");
await poll(async () => (await recentNow()).includes("Arrived meanwhile"), 25_000);
await arrives("Arrived while away");
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
await poll(async () => (await recentNow()).includes("Arrived while away"), 2000);
await tid("integration-back").click();
await shows("integrations-list");
await tid("integration-open-granola").click();
await shows("integration-recent");
step("connected, its page left open: a meeting that arrives is listed by itself, and at once on the way back to the window", !early && (await recentNow()).startsWith("Recent meetings"));

/* 14 — not answering, signed out, and signed in again. */
const patchGranola = (patch) =>
  page.evaluate((p) => {
    const at = window.__cloud.integrations;
    at.connections = at.connections.map((c) => (c.service === "granola" ? { ...c, ...p } : c));
  }, patch);
await page.evaluate(() => (window.__cloud.integrations.silent = true));
await tid("integration-check").click();
await shows("integration-error");
const noAnswer = await text("integration-error");
await patchGranola({ trouble: "down", troubleAt: Date.now() - 60_000 });
await closeCloud();
await openCloud();
await tid("cloud-page-integrations").click();
await tid("integration-open-granola").click();
await shows("integration-trouble");
const down = [await badge(), await text("integration-trouble")];
await page.evaluate(() => (window.__cloud.integrations.silent = false));
await tid("integration-fix").click();
await gone("integration-trouble");
await patchGranola({ trouble: "signin", troubleAt: Date.now() - 60_000 });
await closeCloud();
await openCloud();
await tid("cloud-page-integrations").click();
await tid("integration-open-granola").click();
await shows("integration-trouble");
const out = [await badge(), await text("integration-trouble"), await tid("integration-check").isDisabled()];
const openedBefore = (await openedPages()).length;
await tid("integration-fix").click();
await shows("integration-signing-in");
await shot("19-granola-signed-out");
const caught = (await calls("cloud_integration_catch_up")).length;
await page.evaluate(() => window.__cloud.integrations.signedIn("granola"));
await gone("integration-trouble");
await poll(async () => (await calls("cloud_integration_catch_up")).length === caught + 1);
step(
  "not answering: Check now says so, and after a day the page does; signed out: one button opens Granola's page again, and back from it what came meanwhile is asked for at once",
  noAnswer === "Granola didn’t answer. Doklin tries again within half an hour." &&
    down[0] === "Not answering" &&
    down[1].startsWith("Granola isn’t answering") &&
    down[1].endsWith("Check now") &&
    out[0] === "Signed out" &&
    out[1].startsWith("Granola signed you out") &&
    out[1].endsWith("Sign in") &&
    out[2] === true &&
    (await openedPages()).length === openedBefore + 1 &&
    (await badge()) === "Connected" &&
    (await tid("integration-signing-in").count()) === 0,
  `${noAnswer} ~ ${down.join(" ")} ~ ${out.join(" ")}`,
);

/* 15 — over to an API key, and, its plan over, back to signing in. */
const better = await text("integration-better");
await tid("integration-use-key").click();
await shows("integration-key-form");
const noWayBack = await tid("integration-way-signin").count();
const under = await tid("integration-better").evaluate((row) => row.nextElementSibling.querySelector('[data-testid="integration-key-form"]') !== null);
const saidOnce = (await page.locator(".cloud-page-scroll").innerText()).split("On a Business or Enterprise plan").length - 1;
await tid("integration-key").fill("bad");
await tid("integration-key-save").click();
await shows("integration-key-error");
await tid("integration-key").fill("g");
const forgiven = (await tid("integration-key-error").count()) === 0;
await shot("20-granola-use-key");
await tid("integration-key").fill("grn_ada_0001");
await tid("integration-key-save").click();
await gone("integration-key-form");
await shows("integration-update-key");
await shot("21-granola-key");
const byKey = {
  account: await text("integration-account"),
  webhook: await text("integration-webhook"),
  only: await text("integration-only"),
  recent: await tid("integration-item-open").count(),
  left: (await tid("integration-checks").count()) + (await tid("integration-better").count()) + (await tid("integration-webhook-show").count()),
};
await tid("integration-only-change").click();
await shows("integration-only-folders");
await tid("integration-only-change").click();
await patchGranola({ trouble: "key", troubleAt: Date.now() - 60_000 });
await closeCloud();
await openCloud();
await tid("cloud-page-integrations").click();
await tid("integration-open-granola").click();
await shows("integration-trouble");
const keyRefused = [await badge(), await text("integration-trouble"), await tid("integration-only-change").isDisabled()];
await tid("integration-fix").click();
await shows("integration-key-form");
await shot("22-granola-key-refused");
await tid("integration-way-signin").click();
await tid("integration-sign-in-cancel").click();
await gone("integration-step-sign-in");
await tid("integration-fix").click();
await shows("integration-key-form");
await tid("integration-way-signin").click();
await tid("integration-sign-in").click();
await shows("integration-signing-in");
await page.evaluate(() => window.__cloud.integrations.signedIn("granola"));
await gone("integration-trouble");
await shows("integration-checks");
step(
  "with an API key: said to bring transcripts, it takes over on the same page, with nothing to copy and nothing to check, its folder and its notes as they were; refused, signing in again takes over from it",
  better.includes("with its transcript") &&
    noWayBack === 0 &&
    under &&
    saidOnce === 1 &&
    forgiven &&
    byKey.account.includes("Ada Park") &&
    byKey.webhook === "WebhookDoklin made it in Granola with your key." &&
    byKey.only.includes("by the time Granola writes its summary") &&
    byKey.recent === 5 &&
    byKey.left === 0 &&
    keyRefused[0] === "Needs a new key" &&
    keyRefused[1].startsWith("Granola no longer accepts your API key") &&
    keyRefused[2] === true &&
    (await badge()) === "Connected" &&
    (await tid("integration-step-sign-in").count()) === 0 &&
    (await tid("integration-update-key").count()) === 0,
  JSON.stringify({ better, noWayBack, byKey, keyRefused }),
);

await tid("integration-disconnect").click();
const leaving = await text("integration-leave");
await tid("integration-leave-yes").click();
await shows("integration-about");
step("Disconnect says Granola is signed out of", leaving.includes("Notes signs out of Granola") && (await badge()) === null, leaving);

/* 16 — dark and narrow, connected. */
await page.evaluate(() => {
  window.__cloud.integrations.signedIn("granola");
  window.__cloud.integrations.connections = window.__cloud.integrations.connections.map((c) => (c.service === "granola" ? { ...c, folder: { space: "", dir: "Meetings" }, checks: { every: 180, last: Date.now(), next: Date.now() + 180 * 60_000 } } : c));
  document.documentElement.dataset.theme = "dark";
});
await closeCloud();
await openCloud();
await tid("cloud-page-integrations").click();
await tid("integration-open-granola").click();
await shows("integration-recent");
await shot("23-granola-dark");
await page.setViewportSize({ width: 480, height: 860 });
await shot("24-granola-narrow");
const granolaWide = await page.locator(".cloud-page-scroll").evaluate((el) => el.scrollWidth - el.clientWidth);
step("Granola's page, narrow: nothing runs out sideways", granolaWide <= 0, `${granolaWide}px`);

/* 17 — somebody who may not: no Integrations in the rail. */
await closeCloud();
await page.setViewportSize({ width: 1280, height: 860 });
await page.evaluate(() => {
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, can: s.can.filter((c) => !c.startsWith("integrations.")) }]);
});
await openCloud();
step("without integrations.own there is no Integrations page", (await tid("cloud-page-integrations").count()) === 0 && (await tid("cloud-page-sync").count()) === 1);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
