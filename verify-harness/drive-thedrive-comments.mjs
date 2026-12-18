// Drives the REAL Comments panel (src/DriveComments.tsx) beside the viewer,
// over drive-thedrive-viewer.html and drive-thedrive-view.html (pretend
// workspaces held in memory, their comments drive-comments-stub.ts's),
// through what docs/drive-plan.md's *Comments* says of the Mac and the web.
//
// The walk: the switch carries the open threads; the threads show oldest
// first, with their replies, their mentions as pills and "on version 3",
// which shows that version; the resolved are counted above the list, open
// with Reopen, and Resolve puts a thread back among them; typing in the
// composer never reaches the viewer's keys; `@` opens the documents' list,
// a pick is sent as `people`, ⌘Enter sends, and the panel says who was
// told; Reply answers a thread in its card; Esc in a box never closes the
// viewer; a comment that fails keeps what was typed; Delete thread asks
// first; C writes a comment; a file with none says so; a read that fails
// says so with Try again. Then in the Drive: a mention opens the file's
// viewer with its Comments, one whose file is gone says so, and somebody
// picked who cannot open the file is said.
//
// `PORT` picks the vite server (default 1420).
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const PORT = process.env.PORT ?? "1420";
const VIEWER = `http://localhost:${PORT}/verify-harness/drive-thedrive-viewer.html`;
const DRIVE = `http://localhost:${PORT}/verify-harness/drive-thedrive-view.html`;

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};
async function poll(fn, timeout = 8000, every = 50) {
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
const attempt = async (name, fn) => {
  try {
    const detail = await fn();
    step(name, true, typeof detail === "string" ? detail : "");
  } catch (e) {
    step(name, false, String(e.message ?? e).split("\n")[0]);
  }
};
const expect = (ok, what) => {
  if (!ok) throw new Error(what);
};

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } : {},
);
const errors = [];
async function newPage(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("PAGEERROR:", e.message);
  });
  await page.goto(url);
  return page;
}
async function openViewer(query = "") {
  const page = await newPage(`${VIEWER}${query}`);
  await page.waitForFunction(() => window.__viewer?.ready, null, { timeout: 30000 });
  await page.waitForSelector(".dv");
  return page;
}

const text = async (page, sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ").trim();
const shot = (page, name) => page.screenshot({ path: `${SHOTS}comments-${name}.png` });
const threads = (page) => page.locator('[data-testid="dc-thread"]');
const composer = (page) => page.locator('.dc-foot [data-testid="dc-input"]');
const badge = async (page) => ((await page.locator('[data-testid="dv-comments-count"]').count()) ? text(page, '[data-testid="dv-comments-count"]') : "");
const asked = (page, call) => page.evaluate((c) => window.__viewer.comments.asked.filter((a) => a.call === c).map((a) => a.args), call);
const atList = (page) => page.locator(".doc-mention-menu:not([hidden])");

/* ---------- Beside the viewer ---------- */

let page = await openViewer();

await attempt("the switch carries the open threads, and Details is still what shows first", async () => {
  expect((await text(page, '[data-testid="dv-comments"]')) === "Comments 1", await text(page, '[data-testid="dv-comments"]'));
  expect((await page.locator('[data-testid="dv-comments"]').getAttribute("aria-label")) === "Comments, 1 open", "what it is called");
  expect((await page.locator(".dv-panel [data-testid='drive-details']").count()) === 1, "Details shows");
  const order = await page.locator(".dv-seg button").allInnerTexts();
  expect(order[0].startsWith("Comments") && order[1].trim() === "Details", order.join("|"));
});

await attempt("Comments lists the open threads oldest first, each with its replies", async () => {
  await page.click('[data-testid="dv-comments"]');
  await poll(() => threads(page).count());
  expect((await page.locator(".dv-panel [data-testid='drive-details']").count()) === 0, "Details gave way");
  expect((await threads(page).count()) === 1, "one open thread");
  const said = await threads(page).first().locator('[data-testid="dc-comment"]').allInnerTexts();
  expect(said.length === 2 && said[0].includes("Maya") && said[0].includes("is the stroke too thin") && said[1].includes("You") && said[1].includes("Version 4 makes it thicker"), JSON.stringify(said));
  expect((await page.locator(".dc-entry.is-reply").count()) === 1, "the reply stands in");
  expect((await asked(page, "comments")).length === 1, "read once");
});

await attempt("a mention shows as a pill, by what its writer meant", async () => {
  const pill = threads(page).first().locator(".person-pill");
  expect((await pill.count()) === 1 && (await pill.innerText()) === "@Sherin", "the pill");
  expect((await pill.getAttribute("data-person")) === "u-sherin", "whom it means");
});

await attempt("the resolved are counted above the list, and open with Reopen", async () => {
  expect((await text(page, '[data-testid="dc-resolved"]')) === "1 resolved Show resolved", await text(page, '[data-testid="dc-resolved"]'));
  await page.click('[data-testid="dc-resolved"]');
  await poll(async () => (await threads(page).count()) === 2);
  const first = threads(page).first();
  expect((await first.getAttribute("data-thread")) === "c-000000000003", "the resolved one is above");
  expect((await first.innerText()).includes("Resolved by Maya"), "who resolved it");
  expect((await first.getByRole("button", { name: "Reopen" }).count()) === 1 && (await first.getByRole("button", { name: "Reply" }).count()) === 0, "Reopen is what it offers");
  expect((await text(page, '[data-testid="dc-resolved"]')) === "1 resolved Hide resolved", "and it closes again");
  await shot(page, "resolved");
});

await attempt("“on version 3” says the file has moved on, and shows that version", async () => {
  const chip = page.locator('[data-thread="c-000000000001"] .dc-version');
  expect((await chip.innerText()) === "on version 3", await chip.innerText());
  // The resolved thread says who resolved it there instead.
  expect((await page.locator(".dc-version").count()) === 1, "one chip");
  await chip.click();
  await poll(async () => (await text(page, ".dv-banner > span")) === "You’re looking at version 3, from Maya.");
  await page.getByRole("button", { name: "Back to version 5" }).click();
  await poll(async () => (await page.locator(".dv-banner").count()) === 0);
});

await attempt("Reopen puts a thread back in the list, and Resolve takes it out", async () => {
  await page.locator('[data-thread="c-000000000003"]').getByRole("button", { name: "Reopen" }).click();
  await poll(async () => (await badge(page)) === "2");
  expect((await page.locator('[data-testid="dc-resolved"]').count()) === 0, "nothing is resolved");
  const ids = await threads(page).evaluateAll((els) => els.map((e) => e.dataset.thread));
  expect(ids.join() === "c-000000000001,c-000000000003", "oldest first: " + ids.join());
  await page.locator('[data-thread="c-000000000003"]').getByRole("button", { name: "Resolve" }).click();
  await poll(async () => (await badge(page)) === "1");
  await poll(async () => (await page.locator('[data-thread="c-000000000003"]').innerText()).includes("Resolved by you"));
  await page.click('[data-testid="dc-resolved"]');
  await poll(async () => (await threads(page).count()) === 1);
  const calls = await asked(page, "resolveThread");
  expect(calls.length === 2 && calls[0][1] === "c-000000000003" && calls[0][2] === false && calls[1][2] === true, JSON.stringify(calls));
});

await attempt("typing in the composer never reaches the viewer's keys", async () => {
  const zoom = await text(page, ".dv-pill-num");
  await composer(page).click();
  await page.keyboard.type("j k l f m 0 1 i c + -");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  expect((await composer(page).inputValue()) === "j k l f m 0 1 i c + - \n", JSON.stringify(await composer(page).inputValue()));
  expect((await text(page, ".dv-count")) === "1 of 7", "the same file");
  expect((await text(page, ".dv-pill-num")) === zoom, "the same zoom");
  expect((await page.locator(".dc").count()) === 1, "the same panel");
  expect((await asked(page, "comment")).length === 0, "Enter is a new line, and sends nothing");
  await composer(page).fill("");
});

await attempt("@ opens the documents' list, and Esc there closes the list alone", async () => {
  await composer(page).click();
  await page.keyboard.type("Looks good @");
  await poll(() => atList(page).count());
  const rows = await atList(page).locator('.row[data-kind="person"]').allInnerTexts();
  expect(rows.map((r) => r.trim()).join() === "Arjun Rao,Maya,Sherin", "people, never an agent: " + rows.join());
  await shot(page, "at-list");
  await page.keyboard.press("Escape");
  await poll(async () => (await atList(page).count()) === 0);
  expect((await page.locator(".dv").count()) === 1, "the viewer stays");
  expect((await composer(page).inputValue()) === "Looks good @", "the text stays");
  await composer(page).fill("");
});

await attempt("a pick is written as @ and the name, and ⌘Enter sends it with whom it means", async () => {
  await composer(page).click();
  await page.keyboard.type("Looks good @ar");
  await poll(() => atList(page).count());
  await page.keyboard.press("Enter");
  await page.keyboard.type("can you check?");
  expect((await composer(page).inputValue()) === "Looks good @Arjun Rao can you check?", await composer(page).inputValue());
  await page.keyboard.press("Meta+Enter");
  await poll(async () => (await threads(page).count()) === 2);
  const sent = await asked(page, "comment");
  expect(sent.length === 1 && sent[0][1] === "logo" && sent[0][2] === "Looks good @Arjun Rao can you check?", JSON.stringify(sent));
  expect(JSON.stringify(sent[0][3]) === JSON.stringify({ people: [{ name: "Arjun Rao", id: "u-arjun" }] }), JSON.stringify(sent[0][3]));
  const mine = threads(page).last();
  expect((await mine.locator(".person-pill").innerText()) === "@Arjun Rao", "its pill");
  expect((await mine.locator(".dc-version").count()) === 0, "on the current version: no chip");
  expect((await composer(page).inputValue()) === "", "the box is empty again");
  expect((await badge(page)) === "2", "the switch counts it");
});

await attempt("after it is written, the panel says who was told", async () => {
  expect((await text(page, '[data-testid="dc-note"]')) === "Arjun Rao is told.", await text(page, '[data-testid="dc-note"]'));
  await shot(page, "told");
});

await attempt("a name typed and then taken out again is not sent", async () => {
  await composer(page).click();
  await page.keyboard.type("@may");
  await poll(() => atList(page).count());
  await page.keyboard.press("Enter");
  await composer(page).fill("Never mind.");
  await page.keyboard.press("Control+Enter");
  await poll(async () => (await threads(page).count()) === 3);
  const sent = await asked(page, "comment");
  expect(sent[1][3] === undefined || sent[1][3].people === undefined, JSON.stringify(sent[1][3]));
});

await attempt("Reply answers a thread in its card", async () => {
  const card = page.locator('[data-thread="c-000000000001"]');
  await card.getByRole("button", { name: "Reply" }).click();
  const box = card.locator('[data-testid="dc-input"]');
  await poll(async () => box.evaluate((el) => el === document.activeElement));
  expect((await box.getAttribute("placeholder")) === "Reply, or @ to mention", "its words");
  await page.keyboard.type("Thicker in version 5 too.");
  await card.locator('[data-testid="dc-send"]').click();
  await poll(async () => (await card.locator('[data-testid="dc-comment"]').count()) === 3);
  const sent = await asked(page, "comment");
  expect(sent[2][2] === "Thicker in version 5 too." && sent[2][3].thread === "c-000000000001", JSON.stringify(sent[2]));
  expect((await card.locator('[data-testid="dc-input"]').count()) === 0, "the box went");
  expect((await badge(page)) === "3", "a reply opens no thread");
});

await attempt("Esc in a reply's box puts the box away, and in the composer gives the keys back: the viewer stays", async () => {
  const card = page.locator('[data-thread="c-000000000001"]');
  await card.getByRole("button", { name: "Reply" }).click();
  await poll(() => card.locator('[data-testid="dc-input"]').count());
  await page.keyboard.press("Escape");
  await poll(async () => (await card.locator('[data-testid="dc-input"]').count()) === 0);
  expect((await page.locator(".dv").count()) === 1, "the viewer stays");
  await composer(page).click();
  await page.keyboard.press("Escape");
  expect((await page.locator(".dv").count()) === 1, "the viewer stays");
  expect(await page.evaluate(() => document.activeElement === document.querySelector(".dv")), "the viewer has the keys");
  await page.keyboard.press("ArrowRight");
  await poll(async () => (await text(page, ".dv-count")) === "2 of 7");
  await page.keyboard.press("ArrowLeft");
  await poll(async () => (await text(page, ".dv-count")) === "1 of 7");
  await poll(async () => (await threads(page).count()) === 3);
});

await attempt("a comment that is not written keeps what was typed, and says why", async () => {
  await page.evaluate(() => window.__viewer.comments.failNext(new Error("A comment is at most 10,000 characters; this one has 10,412.")));
  await composer(page).fill("A long one.");
  await page.locator('.dc-foot [data-testid="dc-send"]').click();
  await poll(async () => (await page.locator(".dc-foot [role='alert']").count()) === 1);
  expect((await text(page, ".dc-foot [role='alert']")) === "A comment is at most 10,000 characters; this one has 10,412.", "the sentence");
  expect((await composer(page).inputValue()) === "A long one.", "the draft");
  expect((await threads(page).count()) === 3, "nothing was added");
  await composer(page).fill("");
});

await attempt("Delete thread is in the card's menu, and asks first", async () => {
  const card = threads(page).last();
  const id = await card.getAttribute("data-thread");
  await card.getByRole("button", { name: "More" }).click();
  await card.getByRole("menuitem", { name: "Delete thread" }).click();
  const dlg = page.locator('[data-testid="dc-delete"]');
  await poll(() => dlg.count());
  expect((await dlg.innerText()).includes("Delete this thread?") && (await dlg.innerText()).includes("It and its replies are removed for everyone who can open the file."), await dlg.innerText());
  await shot(page, "delete");
  // The viewer's keys are the question's while it is up.
  await page.keyboard.press("ArrowRight");
  expect((await text(page, ".dv-count")) === "1 of 7", "← → wait");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await poll(async () => (await dlg.count()) === 0);
  expect((await threads(page).count()) === 3 && (await asked(page, "removeThread")).length === 0, "Cancel keeps it");
  await card.getByRole("button", { name: "More" }).click();
  await card.getByRole("menuitem", { name: "Delete thread" }).click();
  await page.locator('[data-testid="dc-delete"]').getByRole("button", { name: "Delete", exact: true }).click();
  await poll(async () => (await threads(page).count()) === 2);
  const calls = await asked(page, "removeThread");
  expect(calls.length === 1 && calls[0][1] === id, JSON.stringify(calls));
  expect((await badge(page)) === "2", "the switch counts it");
  expect((await page.locator(".dv").count()) === 1, "the viewer stays");
});

await attempt("the panel is kept: the next file opens with Comments, and says when there are none", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("ArrowRight");
  await poll(async () => (await page.locator('[data-testid="dc-none"]').count()) === 1);
  expect((await text(page, '[data-testid="dc-none"] strong')) === "No comments yet.", await text(page, '[data-testid="dc-none"]'));
  expect((await badge(page)) === "", "no count for none");
  expect((await page.locator('[data-testid="dc-resolved"]').count()) === 0, "nothing resolved");
  await shot(page, "none");
});

await attempt("I shows Details, and C writes a comment", async () => {
  await page.keyboard.press("i");
  await poll(() => page.locator(".dv-panel [data-testid='drive-details']").count());
  await page.keyboard.press("c");
  await poll(async () => composer(page).evaluate((el) => el === document.activeElement));
  // The C that asked is not typed.
  expect((await composer(page).inputValue()) === "", JSON.stringify(await composer(page).inputValue()));
  await page.keyboard.type("First!");
  await page.keyboard.press("Meta+Enter");
  await poll(async () => (await badge(page)) === "1");
  expect((await threads(page).count()) === 1, "its thread");
});

await attempt("comments that cannot be read say so, with Try again", async () => {
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.evaluate(() => window.__viewer.comments.failNext(new Error("That isn't in the Drive any more: it was moved or deleted, or you can no longer open it.")));
  await page.keyboard.press("ArrowRight");
  await poll(() => page.locator('[data-testid="dc-error"]').count());
  expect((await text(page, '[data-testid="dc-error"] p')).startsWith("That isn't in the Drive any more"), "the sentence");
  await page.locator('[data-testid="dc-error"]').getByRole("button", { name: "Try again" }).click();
  await poll(() => page.locator('[data-testid="dc-none"]').count());
});

await attempt("Esc still goes back to the folder", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("Escape");
  await poll(async () => (await page.locator(".dv").count()) === 0);
});

await attempt("opened from a mention, the viewer shows Comments with the thread that names this person in view", async () => {
  await page.close();
  page = await openViewer("?comments=1&theme=dark");
  await poll(() => threads(page).count());
  expect((await page.locator('[data-testid="dv-comments"]').getAttribute("aria-pressed")) === "true", "Comments is on");
  await poll(() => page.locator('[data-thread="c-000000000001"].is-lit').count());
  await shot(page, "mention-dark");
});
await page.close();

/* ---------- In the Drive ---------- */

page = await newPage(`${DRIVE}?uploads=0`);
await page.waitForSelector('[data-testid^="drive-item-"]');

await attempt("a mention's row opens the file in the viewer, with its Comments", async () => {
  await page.evaluate(() => window.__drive.openMention(window.__drive.ids.logo));
  await page.waitForSelector(".dv");
  await poll(async () => (await threads(page).count()) === 2);
  expect((await text(page, ".dv-name")) === "logo.svg", "the file");
  expect((await text(page, '[data-testid="dv-comments"]')) === "Comments 2", await text(page, '[data-testid="dv-comments"]'));
  await poll(() => page.locator('[data-thread="c-000000000001"].is-lit').count());
  // An agent is named as whose it is.
  expect((await threads(page).last().innerText()).includes("Claude, Maya’s agent"), await threads(page).last().innerText());
  await shot(page, "from-mention");
});

await attempt("what is done in the panel is the folder's too: the row counts with it", async () => {
  await threads(page).last().getByRole("button", { name: "Resolve" }).click();
  await poll(async () => (await text(page, '[data-testid="dv-comments"]')) === "Comments 1");
  await page.keyboard.press("Escape");
  await poll(async () => (await page.locator(".dv").count()) === 0);
});

await attempt("a mention whose file is gone says so", async () => {
  await page.evaluate(() => window.__drive.openMention("d-00000000beef"));
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="drive-note"]')].some((n) => n.textContent.includes("That isn't in the Drive any more")),
  );
  expect((await page.locator(".dv").count()) === 0, "no viewer");
});

await attempt("somebody picked who cannot open the file is said, before it is sent", async () => {
  // pitch-deck.key is in My files: only this person opens it.
  await page.evaluate(() => window.__drive.openMention(window.__drive.ids.pitch, window.__drive.ids.MINE));
  await page.waitForSelector(".dv");
  await poll(() => page.locator('[data-testid="dc-none"]').count());
  await composer(page).click();
  await page.keyboard.type("@may");
  await poll(() => atList(page).count());
  await page.keyboard.press("Enter");
  await poll(() => page.locator('[data-testid="dc-note"]').count());
  expect((await text(page, '[data-testid="dc-note"]')) === "Maya can't open this file, so the mention won't reach them.", await text(page, '[data-testid="dc-note"]'));
});

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed${errors.length ? `, ${errors.length} page error(s)` : ""}`);
process.exit(failed.length || errors.length ? 1 : 0);
