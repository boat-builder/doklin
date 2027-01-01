// Drives the iPhone's editor page (src/ios-editor/: the page the app's web
// view runs, ios/Doklin/NoteEditor.swift) holding a note with a custom view
// (views-note.md, views-note.view), at a phone's width: what the app hands
// it and what it says back (the bridge, src/ios-editor/main.ts). Checks the
// title and tags are the note's first children in every note; that a note
// read here is drawn in its view, takes no keys, hands a tapped link and a
// tapped comment to the app, says where a double tap asked for Edit and
// which block is at the top of the screen; that Edit and Done turn the same
// page editable and back, in place; that the markdown is the note's, drawn
// or plain; that the app can ask whether a view reads and fits with no note
// loaded; and that rich text fields switch between read and edit.
//
//   (cd verify-harness && npm install)   # once
//   pnpm exec vite --port 1420 --strictPort
//   ENGINE=chromium|webkit node verify-harness/drive-views-phone.mjs
import { chromium, webkit } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ENGINE = process.env.ENGINE ?? "chromium";
const ORIGIN = process.env.HARNESS_ORIGIN ?? `http://localhost:${process.env.PORT ?? "1420"}`;
const here = (f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
// The harness note, with a link to another note and a comment on its words
// (its body in the sidecar), which the reader's taps are tried on: in the
// lead, under the figures, in a paragraph each.
const NOTE = here("./views-note.md").replace(
  "- **9 weeks** to launch\n",
  "- **9 weeks** to launch\n\nSee [the home note](Home.md) before the launch.\n\nAnd {==keep the tour short==}{>>#tour1<<}.\n",
);
const META = '{"doklin":"meta","v":1}\n{"t":"mthread","id":"tour1","comments":[{"author":"Ada","at":1757000000000,"body":"Three steps at most."}]}\n';
const VIEW = here("./views-note.view");
const TAGS = [{ name: "Stage", values: ["Draft", "Done"] }];
const WITH_TAGS = `---\nStage: Draft\n---\n${NOTE}`;

const browser = await (ENGINE === "webkit" ? webkit : chromium).launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE === "chromium" });
const page = await context.newPage();
const errors = [];
// Said where they happen too, between the checks, with the stack.
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.log(`PAGEERROR: ${e.message}\n${e.stack ?? ""}`);
});
page.on("console", (m) => {
  if (m.type() !== "error") return;
  errors.push(m.text());
  console.log(`CONSOLE ERROR: ${m.text()} (${m.location().url}:${m.location().lineNumber})`);
});
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failed++;
};

const said = () => page.evaluate(() => window.doklinMessages);
const saidOf = async (kind) => (await said()).filter((m) => m.kind === kind);
const forget = () => page.evaluate(() => (window.doklinMessages.length = 0));
const markdown = () => page.evaluate(() => window.doklin.markdown().markdown);
const waitSaid = (kind, timeout = 5000) =>
  page.waitForFunction((k) => window.doklinMessages.some((m) => m.kind === k), kind, { timeout }).then(
    () => true,
    () => false,
  );

await page.addInitScript(() => {
  window.doklinMessages = [];
});
await page.goto(`${ORIGIN}/src/ios-editor/index.html`);
await page.waitForFunction(() => window.doklinMessages?.some((m) => m.kind === "ready"));

/** Load a note as the app does. */
async function load({ markdown, view = null, shown = true, reading = false, block = null, prefix = null }) {
  await forget();
  await page.evaluate(
    (input) =>
      window.doklin.load({
        base: null,
        meta: input.meta,
        note: "Library/Launch plan.md",
        name: "Launch plan",
        documents: [{ path: "Library/Home.md", fileId: null, section: null }],
        recent: [],
        workspace: "Acme",
        people: null,
        readers: null,
        shares: {},
        naming: false,
        tags: input.tags,
        drive: null,
        ...input.load,
      }),
    { meta: META, tags: TAGS, load: { markdown, view, shown, reading, block, prefix } },
  );
  await page.waitForFunction(() => window.doklinMessages.some((m) => m.kind === "loaded" || m.kind === "failed"), null, { timeout: 20000 });
  const failedLoad = (await saidOf("failed"))[0];
  if (failedLoad) throw new Error(`the page could not load the note: ${failedLoad.message}`);
  await page.waitForTimeout(300);
  return (await saidOf("loaded"))[0].markdown;
}

const headOf = () =>
  page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    const kids = [...pm.children].filter((c) => !c.classList.contains("ProseMirror-trailingBreak"));
    return {
      first: kids[0]?.className ?? "",
      second: kids[1]?.className ?? "",
      tags: [...pm.querySelectorAll(":scope > .dk-note-tags .tag-chip")].map((c) => c.textContent),
      titleValue: pm.querySelector(":scope > .dk-note-title textarea")?.value ?? null,
      oldSlots: document.querySelectorAll("body > #title, body > #tags").length,
    };
  });
const drawn = () => page.evaluate(() => /^dk-view-/.test(document.querySelector(".ProseMirror")?.id ?? ""));
const editable = () => page.evaluate(() => document.querySelector(".ProseMirror")?.getAttribute("contenteditable"));
/** What the note is to VoiceOver: a text box while edited, a document while read. */
const role = () => page.evaluate(() => document.querySelector(".ProseMirror")?.getAttribute("role"));

/* ---------- A plain note: the head inside it ---------- */

const plain = await load({ markdown: WITH_TAGS });
let head = await headOf();
check("a plain note: the title is the editor's first child", head.first.includes("dk-note-title") && head.titleValue === "Launch plan", JSON.stringify(head));
check("and its tags the second, as chips", head.second.includes("dk-note-tags") && head.tags.join("|") === "StageDraft", JSON.stringify(head));
check("nothing of them is left outside the note", head.oldSlots === 0);
check("a plain note is not drawn", !(await drawn()));
check("and is editable once the app says so", (await page.evaluate(() => (window.doklin.editable(true), document.querySelector(".ProseMirror").getAttribute("contenteditable")))) === "true");
check("an edited note is a text box to VoiceOver", (await role()) === "textbox");
check(
  "the markdown is the note's as its file has it, with its comment, link and bold",
  plain === WITH_TAGS,
  JSON.stringify(plain.slice(0, 300)),
);

// Words selected in the title are not the note's: the selection menu's
// Copy as Markdown is not offered for them.
await page.evaluate(() => {
  const field = document.querySelector(".dk-note-title textarea");
  field.focus();
  field.select();
});
await page.waitForTimeout(150);
const sel = (await saidOf("selection")).at(-1);
check("words selected in the title are not the note's", sel && sel.selected === false, JSON.stringify(sel));

/* ---------- A note with a view, read ---------- */

const read = await load({ markdown: WITH_TAGS, view: VIEW, reading: true });
check("read in its view: drawn", await drawn());
check("its markdown is the plain note's", read === plain, JSON.stringify(read.slice(-120)));
check("it takes no keys", (await editable()) === "false");
check("to VoiceOver it is a document, read block by block, not a text box", (await role()) === "document");
check("the title can't be changed while it is read", await page.evaluate(() => document.querySelector(".dk-note-title textarea").readOnly));
check("nothing in it has the focus (no keyboard)", await page.evaluate(() => !document.querySelector(".ProseMirror").contains(document.activeElement)));
head = await headOf();
check("the title and tags are its first children there too", head.first.includes("dk-note-title") && head.second.includes("dk-note-tags"), JSON.stringify(head));
check(
  "the view reaches them (.title, .tags span the grid's columns)",
  await page.evaluate(() => getComputedStyle(document.querySelector(".dk-note-title")).gridColumnStart === "1"),
);
await page.evaluate(() => window.doklin.editable(true));
check("a note read here takes no keys whoever holds it", (await editable()) === "false");

// A tab: tapped, it shows its own body.
const tabsBefore = await page.evaluate(() => document.querySelectorAll("[data-active]").length);
check("its tabs are drawn", tabsBefore > 0);
const shownTab = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".ProseMirror section.phases > .body > section")]
      .map((x) => (x.hasAttribute("data-active") ? "*" : "") + x.querySelector("h3").textContent)
      .join(" "),
  );
const firstTab = await shownTab();
const testTab = page.locator(".ProseMirror section.phases h3", { hasText: "Test" });
await testTab.scrollIntoViewIfNeeded();
await testTab.click();
await page.waitForTimeout(200);
const tapped = await shownTab();
check("a tab's label tapped shows that tab", /\*Test/.test(tapped) && tapped !== firstTab, `${firstTab} -> ${tapped}`);
check("…with no keyboard", await page.evaluate(() => !document.querySelector(".ProseMirror").contains(document.activeElement)));
const faq = page.locator(".ProseMirror section.faq section[data-toggle] > :first-child").first();
const wasOpen = await page.evaluate(() => document.querySelector(".ProseMirror section.faq section[data-toggle]")?.hasAttribute("data-open"));
const faqBox = await faq.boundingBox();
await page.mouse.click(faqBox.x + 8, faqBox.y + faqBox.height / 2);
await page.waitForTimeout(200);
const nowOpen = await page.evaluate(() => document.querySelector(".ProseMirror section.faq section[data-toggle]")?.hasAttribute("data-open"));
check("a section's chevron tapped opens or closes it", wasOpen !== nowOpen, `${wasOpen} -> ${nowOpen}`);

// A tap on a link: the app follows it.
await forget();
const link = page.locator('.ProseMirror a[href="Home.md"]');
await link.scrollIntoViewIfNeeded();
await link.click();
await page.waitForTimeout(200);
const follows = await saidOf("follow");
check("a tapped link goes to the app", follows.length === 1 && follows[0].href === "Home.md" && follows[0].closed === false, JSON.stringify(follows));
check("and the page stays where it is", page.url().endsWith("/src/ios-editor/index.html"));

// A tap on a comment's words: its thread.
await forget();
await page.locator('.ProseMirror .critic-anchor[data-comment-id="tour1"]').click();
await page.waitForTimeout(200);
const threads = await saidOf("thread");
check("a comment's words tapped open its thread", threads.length === 1 && threads[0].id === "tour1", JSON.stringify(threads));

// Scrolling: the block at the top of the screen, once it stops.
await forget();
await page.evaluate(() => window.scrollTo(0, 0));
await page.mouse.wheel(0, 700);
check("scrolling says which block is at the top", await waitSaid("top"));
const top = (await saidOf("top")).at(-1);
check("as load takes it: an index and what its text begins with", top && Number.isInteger(top.block) && top.block > 0 && typeof top.prefix === "string", JSON.stringify(top));

// Shown again there (the page was another note's meanwhile).
await load({ markdown: WITH_TAGS, view: VIEW, reading: true, block: top.block, prefix: top.prefix });
const back = await page.evaluate(() => window.scrollY);
check("loaded at that block, the note is scrolled to it", back > 200, `scrollY ${back}`);
check("still with no keyboard", await page.evaluate(() => !document.querySelector(".ProseMirror").contains(document.activeElement)));

/* ---------- Edit and Done, in place ---------- */

// A double tap on the goals' first line asks for Edit there.
await page.evaluate(() => window.scrollTo(0, 0));
const goal = page.locator(".ProseMirror li", { hasText: "Keep sign-up under two minutes" });
await goal.scrollIntoViewIfNeeded();
const box = await goal.boundingBox();
await forget();
const x = box.x + box.width - 10;
const y = box.y + box.height / 2;
await page.touchscreen.tap(x, y);
await page.waitForTimeout(80);
await page.touchscreen.tap(x, y);
await page.waitForTimeout(200);
check("a double tap asks for Edit", (await saidOf("edit")).length === 1, JSON.stringify(await said()));
const scrollBefore = await page.evaluate(() => window.scrollY);
await forget();
await page.evaluate(() => window.doklin.edit(true));
check("Edit makes the same page editable", (await editable()) === "true" && (await role()) === "textbox");
check("and the title too", await page.evaluate(() => !document.querySelector(".dk-note-title textarea").readOnly));
check("still drawn", await drawn());
check("the note did not move", Math.abs((await page.evaluate(() => window.scrollY)) - scrollBefore) < 40);
await page.keyboard.type(" now");
await page.waitForTimeout(400);
const typed = await markdown();
check("typing goes where the double tap was", typed.includes("- Keep sign-up under two minutes now\n"), typed.slice(0, 600));
const changed = (await saidOf("changed")).at(-1);
check("and the app hears the change", changed?.markdown === typed);
check("nothing else of the note changed", typed === plain.replace("under two minutes", "under two minutes now"));
await page.evaluate(() => window.doklin.read());
check("Done: read again, in place", (await editable()) === "false" && (await drawn()) && (await role()) === "document");
check("no keyboard", await page.evaluate(() => !document.querySelector(".ProseMirror").contains(document.activeElement)));

// Edit from the bar, with no double tap: the caret at the block at the top
// of the screen, and the note stays.
await page.evaluate(() => window.scrollTo(0, 0));
await page.mouse.wheel(0, 500);
await page.waitForTimeout(300);
const before = await page.evaluate(() => window.scrollY);
await page.evaluate(() => window.doklin.edit(true));
const after = await page.evaluate(() => window.scrollY);
check("Edit from the bar leaves the note where it was", Math.abs(after - before) < 40, `${before} → ${after}`);
const caretShown = await page.evaluate(() => {
  const s = window.getSelection();
  if (!s || s.rangeCount === 0) return false;
  const r = s.getRangeAt(0).getBoundingClientRect();
  return r.bottom >= -20 && r.top <= window.innerHeight;
});
check("with the caret on screen", caretShown);
await page.evaluate(() => window.doklin.read());

// A note another device holds: Edit leaves it read-only.
await load({ markdown: WITH_TAGS, view: VIEW, reading: true });
await page.evaluate(() => window.doklin.edit(false));
check("Edit while another device holds it: no keys", (await editable()) === "false");
await page.evaluate(() => window.doklin.editable(true));
check("until the app says it may", (await editable()) === "true");

/* ---------- The view, changed ---------- */

await page.evaluate(() => window.doklin.view(null, false));
check("the view gone: the note shows plain", !(await drawn()));
await page.evaluate((v) => window.doklin.view(v, true), VIEW);
check("the view back: drawn again", await drawn());
await page.evaluate((v) => window.doklin.view(v, false), VIEW);
check("shown plain on this device: not drawn", !(await drawn()));
await page.evaluate(() => window.doklin.view("<view v='1'><style>.note {", true));
check("a view Doklin can't read: not drawn", !(await drawn()));
check("and the markdown is the same throughout", (await markdown()) === plain);

/* ---------- Fit, asked with no note ---------- */

const fits = await page.evaluate(({ view, note }) => window.doklin.fit(view, note, "Launch plan"), { view: VIEW, note: WITH_TAGS });
check("a view that fits: it reads, and nothing is wrong", fits.reads === true && fits.problems.length === 0, JSON.stringify(fits));
const misfit = await page.evaluate(
  ({ view, note }) => window.doklin.fit(view, note.replace("<!-- part: weekly -->\n", ""), "Launch plan"),
  { view: VIEW, note: WITH_TAGS },
);
check("a part gone: it reads, and says what no longer fits", misfit.reads === true && misfit.problems.some((p) => p.includes("weekly")), JSON.stringify(misfit));
const broken = await page.evaluate(() => window.doklin.fit("<view v='1'><stylee></stylee></view>", "# A\n", "A"));
check("a view that doesn't read: why, in a sentence", broken.reads === false && broken.problems.length === 1 && /\.$/.test(broken.problems[0]), JSON.stringify(broken));

/* ---------- A template in the shared iPhone editor ---------- */
await load({ markdown: here("./rich.md"), view: here("./rich.view"), reading: true });
const rich = page.locator("small.badge [data-dk-field]");
check("the badge starts read-only", await rich.getAttribute("contenteditable") === "false" && await rich.getAttribute("role") === "document");
check("at 390px the cards stack", await page.locator(".grid").evaluate(g => g.children[0].offsetTop < g.children[1].offsetTop));
await page.evaluate(() => window.doklin.edit(true));
await rich.click();
await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
await page.keyboard.type("Phone title");
check("the repeated heading and Markdown change together", await page.locator("[data-dk-layout] h2").innerText() === "Phone title" && (await markdown()).includes("## Phone title"));
await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
await page.evaluate(() => window.doklin.command("bold"));
check("the native formatting command keeps focus in the field", await rich.evaluate(el => el === document.activeElement) && (await markdown()).includes("**Phone title**"));
await page.evaluate(() => window.doklin.command("undo"));
check("native undo restores the plain heading", (await markdown()).includes("## Phone title"));
await page.evaluate(() => window.doklin.read());
check("Done turns the rich field read-only", await rich.getAttribute("contenteditable") === "false");

check("no errors in the page", errors.length === 0, errors.join("\n"));

await browser.close();
console.log(failed ? `\n${failed} failed` : "\n0 failed");
process.exit(failed ? 1 : 0);
