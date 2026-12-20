// Drives links between documents in the editor (src/linkMark.ts,
// src/mentionMenu.ts) in Chromium, on two real editors of one workspace
// (doclinks.html): a note opened with link records shows each link where its
// file is now and writes what a save writes, with its records after it; a
// link that can't be opened is greyed and not followed by its path; a rename
// while the note is open relinks it, outside the undo history; the `@` list
// picks a document, says who can open one in a narrower section, and leaves
// typed text alone; a name with a # or a ? is written percent-encoded, after
// a rename and from the list; and a copy carries the links' records to a
// paste into a note in another folder, while what other apps are given holds
// none of them.
// And people (src/personNode.ts, src/docPeople.ts): a mention is a pill with
// its person's name now, greyed for somebody removed; the list offers a
// date, the people who can open the note, then everyone else, then
// documents; picking somebody who can't open it says so, with whom to share
// it with; a date is written as words; a comment shows its mentions as
// pills. A comment's box opens the same list (src/atList.ts): a date, a
// person or a document picked there is written into the box, and a comment
// shows a link to a document by the document's name now and opens it where
// it is now, greyed when it can't be opened.
// Needs the repo-root vite dev server; `PORT` picks it (default 1420).
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 10000, every = 100) {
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
  return last;
}

const RUNNER_CHROMIUM = "/opt/pw-browsers/chromium";
const browser = await chromium.launch({
  ...(existsSync(RUNNER_CHROMIUM) ? { executablePath: RUNNER_CHROMIUM } : {}),
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1180, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const PORT = process.env.PORT ?? "1420";
await page.goto(`http://localhost:${PORT}/verify-harness/doclinks.html`);
await poll(() => page.evaluate(() => document.querySelectorAll(".milkdown .ProseMirror").length === 3));

const editor = (id) => `[data-note="${id}"] .ProseMirror`;
const linksOf = (id) =>
  page.$$eval(`${editor(id)} a`, (as) =>
    as.map((a) => ({ words: a.textContent, href: a.getAttribute("href"), closed: !!a.querySelector(".doc-link-closed") })),
  );
// What the note's editor last said, split into the note and its records.
const said = (id, which = "md") =>
  page.evaluate(
    ([id, which]) => {
      const list = window.__said[id][which];
      const last = list[list.length - 1] ?? "";
      const { md, records, people } = window.__split(last);
      return {
        md,
        records: Object.fromEntries(records.map((r) => [r.id, r.file])),
        people: Object.fromEntries(people.map((r) => [r.id, r.member])),
        raw: last,
      };
    },
    [id, which],
  );

/* ---------- Opening a note ---------- */
{
  const links = await linksOf("q1");
  const shown = links.map((l) => `${l.words}→${l.href}${l.closed ? " (closed)" : ""}`);
  step(
    "each link with a record is shown where its file is now",
    JSON.stringify(shown) ===
      JSON.stringify([
        "launch-plan-v2→../GTM/launch-plan-v2.md",
        "the budget→../Money/budget.md",
        "board-plan-final→../../Shared with me/Board/board-plan-final.md",
        "old-note→old-note.md (closed)",
        "notes→notes.md",
        "the web→https://example.com",
      ]),
    shown.join(", "),
  );
  const first = await said("q1");
  step(
    "what it hands back is what a save writes: current links, a narrower section's written back",
    first.md.includes("[launch-plan-v2](../GTM/launch-plan-v2.md)") &&
      first.md.includes("[the budget](../Money/budget.md)") &&
      first.md.includes("[board-plan](<../../Shared with me/Board/board-plan.md>)") &&
      first.md.includes("[old-note](old-note.md)") &&
      first.md.includes("[notes](notes.md)") &&
      !first.md.includes("doklin-records"),
    first.md.replace(/\n/g, "⏎").slice(0, 300),
  );
  step(
    "and the records its sidecar is to hold, one by its path into Library",
    JSON.stringify(first.records) ===
      JSON.stringify({
        "../GTM/launch-plan-v2.md": "f-launch",
        "../Money/budget.md": "f-budget",
        "../../Shared with me/Board/board-plan.md": "f-board",
        "old-note.md": "f-gone",
        "notes.md": "f-notes",
      }),
    JSON.stringify(first.records),
  );
}

/* ---------- Following ---------- */
{
  await page.click(`${editor("q1")} a[href="old-note.md"]`);
  await page.click(`${editor("q1")} a[href="../GTM/launch-plan-v2.md"]`);
  const opened = await page.evaluate(() => window.__said.q1.opened);
  step(
    "a link that can't be opened is handed on as closed; one that can, by where it is now",
    JSON.stringify(opened) ===
      JSON.stringify([
        { href: "old-note.md", closed: true },
        { href: "../GTM/launch-plan-v2.md", closed: false },
      ]),
    JSON.stringify(opened),
  );
}

/* ---------- A rename while the note is open ---------- */
// The workspace's documents from here on: one renamed.
const RENAMED = [
  { path: "Library/GTM/launch-final.md", fileId: "f-launch", section: null },
  { path: "Library/Money/budget.md", fileId: "f-budget", section: null },
  { path: "Shared with me/Board/board-plan-final.md", fileId: "f-board", section: "s-board" },
  { path: "Library/Roadmap/notes.md", fileId: "f-notes", section: null },
  { path: "Library/Roadmap/q1.md", fileId: "f-q1", section: null },
  { path: "Library/Deep/Down/other.md", fileId: "f-other", section: null },
  { path: "My files/todo.md", fileId: "f-todo", section: "p-me" },
];
{
  const before = await page.evaluate(() => window.__said.q1.md.length);
  await page.evaluate((docs) => window.__setDocs(docs), RENAMED);
  await poll(() => page.evaluate(() => window.__said.q1.relinked.length === 1));
  const relinked = await said("q1", "relinked");
  const links = await linksOf("q1");
  const after = await page.evaluate(() => window.__said.q1.md.length);
  step(
    "a rename shows the link's new name and writes it, said as a relink",
    links[0].words === "launch-final" &&
      links[0].href === "../GTM/launch-final.md" &&
      relinked.md.includes("[launch-final](../GTM/launch-final.md)") &&
      relinked.records["../GTM/launch-final.md"] === "f-launch",
    `${links[0].words} ${links[0].href}`,
  );
  step("the text as it stood is said first", after === before + 1, `${before} → ${after}`);
  const others = await page.evaluate(() => window.__said.other.relinked.length);
  step("a note with no link to it is not relinked", others === 0);

  // Undo after an edit takes the edit back, not the new name.
  await page.click(`${editor("q1")} p:last-of-type`);
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  const undone = await linksOf("q1");
  step("undo never brings the old name back", undone[0].words === "launch-final", undone[0].words);
}

/* ---------- The @ list ---------- */
const menu = () =>
  page.evaluate(() => {
    const el = document.querySelector(".doc-mention-menu");
    if (!el || el.hidden) return null;
    return [...el.querySelectorAll(".row")].map((r) => ({
      name: r.querySelector(".name")?.textContent,
      section: r.querySelector(".section")?.textContent ?? null,
      who: r.querySelector(".who")?.textContent ?? null,
      selected: r.classList.contains("selected"),
    }));
  });
{
  await page.click(`${editor("q1")} p:last-of-type`);
  await page.keyboard.press("End");
  await page.keyboard.type(" @lau");
  const rows = await poll(menu);
  step("typing @ and a name lists the documents that match", rows?.[0]?.name === "launch-final", JSON.stringify(rows));
  await page.keyboard.press("Enter");
  await poll(async () => !(await menu()));
  const last = await page.$eval(`${editor("q1")} p:last-of-type`, (p) => p.textContent);
  const links = await linksOf("q1");
  const picked = links.find((l, i) => i > 4 && l.words === "launch-final");
  step(
    "Enter puts a named link in place of the @ and what followed it",
    last === "Last line launch-final " && picked?.href === "../GTM/launch-final.md",
    JSON.stringify(last),
  );

  await page.keyboard.type("@board");
  const board = await poll(menu);
  step(
    "a document in a narrower section says which and who can open it",
    board?.[0]?.name === "board-plan-final" &&
      board[0].section === "Board" &&
      board[0].who === "Only the people “Board” is shared with can open it.",
    JSON.stringify(board),
  );
  await page.keyboard.press("Tab");
  await poll(async () => !(await menu()));
  const notices = await page.evaluate(() => window.__notices);
  step(
    "picking it tells the author what everyone who reads the note will see",
    notices.length === 1 &&
      notices[0] ===
        "Everyone who can read this note can see “board-plan-final”, but only the people it is shared with can open it.",
    JSON.stringify(notices),
  );
  // Report now: the editor hands its markdown on after a short pause.
  await page.waitForTimeout(400);
  const now = await said("q1");
  step(
    "a picked link is written where its file is now, with its record, even in a narrower section",
    now.md.includes("[launch-final](../GTM/launch-final.md) [board-plan-final](<../../Shared with me/Board/board-plan-final.md>)") &&
      now.records["../../Shared with me/Board/board-plan-final.md"] === "f-board" &&
      now.records["../../Shared with me/Board/board-plan.md"] === "f-board",
    now.md.split("\n").filter((l) => l.startsWith("Last")).join(" "),
  );

  await page.keyboard.type("@zzz ");
  await page.waitForTimeout(150);
  step("a space with nothing matching leaves the text as typed", (await menu()) === null);
  await page.keyboard.type("@lau");
  await poll(menu);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  const escaped = await page.$eval(`${editor("q1")} p:last-of-type`, (p) => p.textContent);
  step("Esc closes it and leaves the text", (await menu()) === null && escaped.endsWith("@zzz @lau"), JSON.stringify(escaped));
  await page.keyboard.type(" mail a@lau");
  await page.waitForTimeout(150);
  step("an @ inside a word opens nothing", (await menu()) === null);
}

/* ---------- Copy, and paste into a note in another folder ---------- */
{
  // Select the paragraph with the two links.
  await page.evaluate((sel) => {
    const p = [...document.querySelectorAll(`${sel} p`)].find((x) => x.textContent.startsWith("See "));
    const range = document.createRange();
    range.selectNodeContents(p);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range);
  }, editor("q1"));
  await page.waitForTimeout(150);
  const copied = await page.evaluate((sel) => {
    const data = new DataTransfer();
    document.querySelector(sel).dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    window.__copied = data;
    return { text: data.getData("text/plain"), html: data.getData("text/html"), note: data.getData("application/x-doklin-note") };
  }, editor("q1"));
  const carried = copied.note ? JSON.parse(copied.note) : null;
  step(
    "a copy holds the markdown for a note of this app, with no records in it",
    carried?.md.includes("[launch-final](../GTM/launch-final.md)") && !carried.md.includes("doklin-records"),
    copied.note,
  );
  step(
    "and its links' records beside it, with the note they came from",
    carried?.from === "Library/Roadmap/q1.md" && carried.records.some((r) => r.file === "f-launch"),
    copied.note,
  );
  step(
    "what other apps are given has the links' words and no path: it leads nowhere outside the workspace",
    copied.text.includes("launch-final") && ![copied.text, copied.html].some((v) => /\.md|doklin-records|f-launch/.test(v)),
    `${JSON.stringify(copied.text)} ${copied.html}`,
  );

  await page.click(`${editor("other")} p:last-of-type`);
  await page.keyboard.press("End");
  await page.evaluate((sel) => {
    document.querySelector(sel).dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: window.__copied, bubbles: true, cancelable: true }),
    );
  }, editor("other"));
  const pasted = await linksOf("other");
  step(
    "pasted into a note in another folder, each link still leads to its file",
    pasted.some((l) => l.words === "launch-final" && l.href === "../../GTM/launch-final.md") &&
      pasted.some((l) => l.words === "the budget" && l.href === "../../Money/budget.md"),
    JSON.stringify(pasted),
  );
  await page.waitForTimeout(400);
  const other = await said("other");
  step(
    "and keeps its record there",
    other.records["../../GTM/launch-final.md"] === "f-launch" && other.records["../../Money/budget.md"] === "f-budget",
    JSON.stringify(other.records),
  );
}

/* ---------- People: a note with mentions ---------- */
const pillsOf = (id) =>
  page.$$eval(`${editor(id)} .person-pill`, (els) =>
    els.map((e) => `${e.textContent}${e.classList.contains("is-gone") ? " (gone)" : ""}=${e.getAttribute("data-person")}`),
  );
// The `@` list on screen, whichever note's it is: its group names, rows and
// the line between the people who can open the note and the rest.
const listed = () =>
  page.evaluate(() => {
    const el = [...document.querySelectorAll(".doc-mention-menu:not(.for-comment)")].find((m) => !m.hidden);
    if (!el) return null;
    return [...el.children].map((c) =>
      c.classList.contains("group")
        ? `[${c.textContent}]`
        : c.classList.contains("rule")
          ? "—"
          : c.classList.contains("none")
            ? `(${c.textContent})`
            : `${c.querySelector(".name").textContent}${c.querySelector(".where").textContent ? ` · ${c.querySelector(".where").textContent}` : ""}${c.classList.contains("selected") ? " *" : ""}`,
    );
  });
const lastLine = (id) => page.$eval(`${editor(id)} p:last-of-type`, (p) => p.textContent);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const today = new Date();
const todayWords = `${MONTHS[today.getMonth()]} ${today.getDate()}, ${today.getFullYear()}`;
{
  const pills = await pillsOf("talk");
  step(
    "a mention with a record is a pill with its person's name now; somebody removed is greyed; a name one person has needs no record",
    JSON.stringify(pills) === JSON.stringify(["@Maya Chen=m-1", "@Dana Old (gone)=m-5", "@Bo Li=m-2"]),
    JSON.stringify(pills),
  );
  const text = await page.$eval(`${editor("talk")} p`, (p) => p.textContent);
  const code = await page.$eval(`${editor("talk")} code`, (c) => c.innerHTML);
  step(
    "a name two people share stays text, and so does one in code",
    text.includes("Not @Sam Lee, nor @Bo Li in code.") && code === "@Bo Li",
    `${text} | ${code}`,
  );
  const first = await said("talk");
  step(
    "what it hands back says each mention's name now, with the records its sidecar is to hold",
    first.md.includes("Ask @Maya Chen and @Dana Old about it, or @Bo Li. Not @Sam Lee, nor `@Bo Li` in code.") &&
      !first.md.includes("doklin-records") &&
      JSON.stringify(first.people) === JSON.stringify({ "maya chen": "m-1", "dana old": "m-5", "bo li": "m-2" }),
    `${JSON.stringify(first.people)} ${first.md.split("\n")[2]}`,
  );
  const body = () => page.$$eval('[data-note="talk"] .comment-entry-body', (els) => els.map((e) => e.innerHTML));
  const comment = await body();
  step(
    "a comment shows its mentions as pills, by the document's records",
    comment[0] ===
      '<span class="person-pill" data-person="m-1">@Maya Chen</span> can you? cc <span class="person-pill" data-person="m-2">@Bo Li</span>, not @Sam Lee',
    comment[0],
  );

  // Somebody is renamed while the note is open.
  const before = await page.evaluate(() => window.__said.talk.md.length);
  await page.evaluate(() =>
    window.__setPeople([
      { id: "m-1", name: "Maya Patel", gone: false },
      { id: "m-2", name: "Bo Li", gone: false },
      { id: "m-3", name: "Sam Lee", gone: false },
      { id: "m-4", name: "Sam Lee", gone: false },
      { id: "m-5", name: "Dana Old", gone: true },
      { id: "m-6", name: "Zed Quill", gone: false },
    ]),
  );
  await poll(() => page.evaluate(() => window.__said.talk.relinked.length === 1));
  const renamed = await said("talk", "relinked");
  const after = await page.evaluate(() => window.__said.talk.md.length);
  step(
    "a rename shows the pill's new name and writes it, said as a relink after the text as it stood",
    (await pillsOf("talk"))[0] === "@Maya Patel=m-1" &&
      renamed.md.includes("Ask @Maya Patel and") &&
      renamed.people["maya patel"] === "m-1" &&
      !("maya chen" in renamed.people) &&
      after === before + 1,
    `${JSON.stringify(renamed.people)} ${before} → ${after}`,
  );
  const commentNow = await body();
  const saidNow = await said("talk", "relinked");
  step(
    "a comment keeps the words it was written with, and its pill says the name now",
    commentNow[0].startsWith('<span class="person-pill" data-person="m-1">@Maya Patel</span> can you?') &&
      saidNow.md.includes(": @Maya C can you? cc @Bo Li, not @Sam Lee<<}"),
    commentNow[0],
  );
  const quiet = await page.evaluate(() => [window.__said.q1.relinked.length, window.__said.other.relinked.length]);
  step("a note that mentions nobody is not relinked for it", JSON.stringify(quiet) === JSON.stringify([1, 0]), JSON.stringify(quiet));
}

/* ---------- People and dates in the @ list ---------- */
{
  await page.click(`${editor("talk")} p:last-of-type`);
  await page.keyboard.press("End");
  const asked = await page.evaluate(() => window.__asked);
  await page.keyboard.type(" @");
  const open = await poll(listed);
  step(
    "with nothing typed: today, the people who can open the note, a line, everyone else, then documents",
    JSON.stringify(open?.slice(0, 9)) ===
      JSON.stringify([
        "[Date]",
        `Today · ${todayWords} *`,
        "[People]",
        "Maya Patel",
        "Sam Lee",
        "—",
        "Bo Li · can't open this",
        "Sam Lee · can't open this",
        "Zed Quill · can't open this",
      ]) &&
      open[9] === "[Documents]" &&
      !open.some((r) => r.startsWith("Dana")),
    JSON.stringify(open),
  );
  step("opening it asks for the people anew", (await page.evaluate(() => window.__asked)) === asked + 1);

  await page.keyboard.type("ze");
  const zed = await poll(async () => {
    const rows = await listed();
    return rows?.length === 2 ? rows : null;
  });
  step("what is typed filters the people", JSON.stringify(zed) === JSON.stringify(["[People]", "Zed Quill · can't open this *"]), JSON.stringify(zed));
  await page.keyboard.press("Enter");
  await poll(async () => !(await listed()));
  const told = await page.evaluate(() => [window.__notices[window.__notices.length - 1], window.__shares]);
  step(
    "picking somebody who can't open the note puts their pill in, and says so with whom to share it with",
    (await lastLine("talk")) === "End line @Zed Quill " &&
      (await pillsOf("talk")).includes("@Zed Quill=m-6") &&
      JSON.stringify(told) === JSON.stringify(["Zed Quill can't open this. Share it?", ["m-6"]]),
    `${JSON.stringify(await lastLine("talk"))} ${JSON.stringify(told)}`,
  );

  await page.keyboard.type("@may");
  await poll(listed);
  await page.keyboard.press("Enter");
  await poll(async () => !(await listed()));
  const notices = await page.evaluate(() => window.__notices.length);
  step(
    "somebody who can open it is mentioned with nothing said",
    (await lastLine("talk")) === "End line @Zed Quill @Maya Patel " && (await page.evaluate(() => window.__shares.length)) === 1,
    await lastLine("talk"),
  );
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  step("Backspace takes a pill out whole", (await lastLine("talk")) === "End line @Zed Quill ", JSON.stringify(await lastLine("talk")));

  // The pointer chooses a row only by moving: a list that opens under a
  // pointer at rest leaves the choice with the keyboard.
  const FIRST = JSON.stringify(["[People]", "Sam Lee *", "—", "Sam Lee · can't open this"]);
  const SECOND = JSON.stringify(["[People]", "Sam Lee", "—", "Sam Lee · can't open this *"]);
  /** The middle of the list's second row, once the list has stopped moving. */
  const secondRow = () => {
    let last = null;
    return poll(async () => {
      const now = await page.evaluate(() => {
        const menu = [...document.querySelectorAll(".doc-mention-menu:not(.for-comment)")].find((m) => !m.hidden);
        const r = menu?.querySelectorAll(".row")[1]?.getBoundingClientRect();
        return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null;
      });
      const still = now && last && now.x === last.x && now.y === last.y;
      last = now;
      return still ? now : null;
    });
  };
  const shut = async () => {
    await page.keyboard.press("Escape");
    await poll(async () => !(await listed()));
    for (let i = 0; i < 4; i += 1) await page.keyboard.press("Backspace");
  };
  // Park the pointer where the list's second row is, until the list opens under it.
  let parked = null;
  for (let round = 0; round < 4; round += 1) {
    await page.keyboard.type("@sam");
    const at = await secondRow();
    if (parked && at.x === parked.x && at.y === parked.y) break;
    await page.mouse.move(at.x, at.y);
    parked = at;
    await shut();
  }
  await page.waitForTimeout(250);
  const under = await page.evaluate((at) => Boolean(document.elementFromPoint(at.x, at.y)?.closest(".doc-mention-menu .row")), parked);
  const rested = JSON.stringify(await listed());
  await page.mouse.move(parked.x + 2, parked.y + 2);
  await page.mouse.move(parked.x + 4, parked.y + 3);
  const moved = await poll(async () => (JSON.stringify(await listed()) === SECOND ? SECOND : null), 2000).catch(() => null);
  await shut();
  await page.mouse.move(5, 5);
  step(
    "a list that opens under a pointer at rest keeps the first row chosen; the pointer chooses a row when it moves",
    under && rested === FIRST && moved === SECOND && (await lastLine("talk")) === "End line @Zed Quill ",
    `${under ? "under the pointer" : "not under the pointer"} ${rested} ${moved} ${JSON.stringify(await lastLine("talk"))}`,
  );

  // Two people of one name: whoever is picked is who is meant, and a second
  // of the name is told the first keeps it.
  await page.keyboard.type("@sam");
  const sams = await poll(listed);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await poll(async () => !(await listed()));
  await page.keyboard.type("@sam");
  await poll(listed);
  await page.keyboard.press("Enter");
  await poll(async () => !(await listed()));
  const said2 = await page.evaluate((from) => [window.__notices.slice(from), window.__shares], notices);
  step(
    "of two people of one name the one picked is mentioned; a second of the name is told the first keeps it",
    JSON.stringify(sams) === JSON.stringify(["[People]", "Sam Lee *", "—", "Sam Lee · can't open this"]) &&
      JSON.stringify((await pillsOf("talk")).slice(-2)) === JSON.stringify(["@Sam Lee=m-4", "@Sam Lee=m-3"]) &&
      JSON.stringify(said2) ===
        JSON.stringify([
          ["Sam Lee can't open this. Share it?", "This already mentions another Sam Lee. A mention goes by its name, so this one means them too."],
          ["m-6", "m-4"],
        ]),
    `${JSON.stringify(sams)} ${JSON.stringify(said2)}`,
  );

  await page.keyboard.type("@tod");
  const tod = await poll(listed);
  await page.keyboard.press("Enter");
  await poll(async () => !(await listed()));
  await page.keyboard.type("@5 dec");
  const typed = await poll(async () => {
    const rows = await listed();
    return rows?.[0] === "[Date]" ? rows : null;
  });
  await page.keyboard.press("Tab");
  await poll(async () => !(await listed()));
  const year = today.getFullYear();
  step(
    "a date is picked by a word or typed, and written as words with no @",
    JSON.stringify(tod?.slice(0, 2)) === JSON.stringify(["[Date]", `Today · ${todayWords} *`]) &&
      typed?.[1]?.startsWith(`December 5, ${year} · `) &&
      (await lastLine("talk")).endsWith(`@Sam Lee @Sam Lee ${todayWords} December 5, ${year} `),
    `${JSON.stringify(typed)} ${JSON.stringify(await lastLine("talk"))}`,
  );
  await page.keyboard.type("@31/02 x");
  await page.waitForTimeout(150);
  step("a date that doesn't exist offers nothing, and a space leaves it as typed", (await listed()) === null && (await lastLine("talk")).endsWith("@31/02 x"));

  await page.waitForTimeout(400);
  const now = await said("talk");
  step(
    "what is written: an @ and each person's name, the first of a name its record, a date as words",
    now.md.includes(`End line @Zed Quill @Sam Lee @Sam Lee ${todayWords} December 5, ${year} @31/02 x`) &&
      JSON.stringify(now.people) ===
        JSON.stringify({ "maya patel": "m-1", "dana old": "m-5", "bo li": "m-2", "zed quill": "m-6", "sam lee": "m-4" }),
    `${JSON.stringify(now.people)} ${now.md.split("\n").filter((l) => l.startsWith("End")).join("")}`,
  );

  // A name typed by hand, in a note everyone can open.
  await page.click(`${editor("q1")} p:last-of-type`);
  await page.keyboard.press("End");
  await page.keyboard.type(" @zed quill, and @Sam Lee");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  const hand = await said("q1");
  step(
    "an @ and a full name typed by hand gets its record when exactly one person has the name",
    JSON.stringify(hand.people) === JSON.stringify({ "zed quill": "m-6" }) && hand.md.includes("@zed quill, and @Sam Lee"),
    JSON.stringify(hand.people),
  );
}

/* ---------- Dates and people in a comment's box ---------- */
{
  const boxList = () =>
    page.evaluate(() => {
      const el = document.querySelector(".doc-mention-menu.for-comment");
      if (!el) return null;
      return [...el.querySelectorAll(".group, .row, .rule, .none")].map((c) =>
        c.classList.contains("rule")
          ? "—"
          : c.classList.contains("group")
            ? `[${c.textContent}]`
            : c.classList.contains("none")
              ? `(${c.textContent})`
              : `${c.querySelector(".name").textContent}${c.dataset.kind === "person" && c.querySelector(".where").textContent ? " · can't" : ""}${c.classList.contains("selected") ? " *" : ""}`,
      );
    });
  // The date as picking it writes it, on this machine's day.
  const words = (ahead) => {
    const d = new Date();
    d.setDate(d.getDate() + ahead);
    return `${d.toLocaleString("en-US", { month: "long" })} ${d.getDate()}, ${d.getFullYear()}`;
  };
  await page.click('[data-note="talk"] .comment-card');
  const box = '[data-note="talk"] .comment-reply-composer textarea';
  await poll(() => page.$(box));
  await page.click(box);
  await page.keyboard.type("ok @");
  const open = await poll(boxList);
  step(
    "an @ in a comment's box offers what the note's does: today, then people (those who can open the document, a line, then the rest), then documents",
    JSON.stringify(open) ===
      JSON.stringify([
        "[Date]",
        "Today *",
        "[People]",
        "Maya Patel",
        "Sam Lee",
        "—",
        "Bo Li · can't",
        "Sam Lee · can't",
        "Zed Quill · can't",
        "[Documents]",
        "board-plan-final",
        "budget",
        "launch-final",
        "notes",
        "other",
        "q1",
      ]),
    JSON.stringify(open),
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  step(
    "Esc closes the list and leaves the box and its text",
    (await boxList()) === null && (await page.$eval(box, (e) => e.value)) === "ok @" && (await page.evaluate((sel) => document.activeElement === document.querySelector(sel), box)),
  );
  await page.keyboard.type(" @bo");
  await poll(boxList);
  await page.keyboard.press("Enter");
  await poll(async () => (await boxList()) === null);
  const value = await page.$eval(box, (e) => e.value);
  const picked = await page.evaluate(() => window.__picked);
  step(
    "Enter picks: the box says @ and the name, and the app hears who",
    value === "ok @ @Bo Li " && JSON.stringify(picked) === JSON.stringify(["m-2"]),
    `${JSON.stringify(value)} ${JSON.stringify(picked)}`,
  );
  await page.keyboard.type("thanks");
  await page.keyboard.press("Enter");
  const posted = await poll(async () => {
    const bodies = await page.$$eval('[data-note="talk"] .comment-entry-body', (els) => els.map((e) => e.innerHTML));
    return bodies.length === 2 ? bodies : null;
  });
  await page.waitForTimeout(400);
  const now = await said("talk");
  step(
    "the reply keeps its words and shows the mention as a pill",
    posted?.[1] === 'ok @ <span class="person-pill" data-person="m-2">@Bo Li</span> thanks' && now.md.includes(": ok @ @Bo Li thanks<<}"),
    JSON.stringify(posted),
  );

  // A date, as the note's list offers it.
  const heardBefore = JSON.stringify(await page.evaluate(() => window.__picked));
  await page.click(box);
  await page.keyboard.type("by @tom");
  const tomorrow = await poll(boxList);
  step("a word after the @ offers its date", JSON.stringify(tomorrow) === JSON.stringify(["[Date]", "Tomorrow *"]), JSON.stringify(tomorrow));
  await page.keyboard.press("Enter");
  await poll(async () => (await boxList()) === null);
  const dated = await page.$eval(box, (e) => e.value);
  step(
    "Enter picks: the date is written as words in place of the @, and nobody is picked",
    dated === `by ${words(1)} ` && JSON.stringify(await page.evaluate(() => window.__picked)) === heardBefore,
    JSON.stringify(dated),
  );
  await page.keyboard.type("or @5 ");
  const begun = await poll(boxList);
  step(
    "the start of a typed date keeps the list open through its space, saying what a date is",
    JSON.stringify(begun) === JSON.stringify(["(A date is a day and a month: “5 dec”, “dec 5” or “5/12”.)"]),
    JSON.stringify(begun),
  );
  await page.keyboard.type("jan");
  const typedDate = await poll(async () => {
    const list = await boxList();
    return list?.length === 2 ? list : null;
  });
  await page.keyboard.press("Tab");
  await poll(async () => (await boxList()) === null);
  const year = new Date().getFullYear();
  const both = await page.$eval(box, (e) => e.value);
  step(
    "a typed date offers itself, and Tab picks it",
    JSON.stringify(typedDate) === JSON.stringify(["[Date]", `January 5, ${year} *`]) && both === `by ${words(1)} or January 5, ${year} `,
    `${JSON.stringify(typedDate)} ${JSON.stringify(both)}`,
  );
  await page.keyboard.type("@zz ");
  await page.waitForTimeout(150);
  step("a space with nothing to pick closes the list: it was text", (await boxList()) === null && (await page.$eval(box, (e) => e.value)).endsWith("@zz "));
  await page.keyboard.press("Enter");
  const third = await poll(async () => {
    const bodies = await page.$$eval('[data-note="talk"] .comment-entry-body', (els) => els.map((e) => e.textContent));
    return bodies.length === 3 ? bodies[2] : null;
  });
  step("the reply says the dates as words", third === `by ${words(1)} or January 5, ${year} @zz`, JSON.stringify(third));
}

/* ---------- Documents in a comment's box, and links in a comment ---------- */
{
  const boxDocs = () =>
    page.evaluate(() => {
      const el = document.querySelector(".doc-mention-menu.for-comment");
      if (!el) return null;
      return [...el.querySelectorAll(".group, .row")].map((c) =>
        c.classList.contains("group")
          ? `[${c.textContent}]`
          : `${c.querySelector(".name").textContent}${c.querySelector(".section") ? ` in ${c.querySelector(".section").textContent}` : ""}${c.querySelector(".who") ? `: ${c.querySelector(".who").textContent}` : ""}${c.classList.contains("selected") ? " *" : ""}`,
      );
    });
  const gone = () => poll(async () => (await page.$(".doc-mention-menu.for-comment")) === null);
  const box = '[data-note="talk"] .comment-reply-composer textarea';
  // The comment's links as they show: words, where a click goes, greyed.
  const shownLinks = () =>
    page.$$eval('[data-note="talk"] .comment-entry-body a', (as) =>
      as.map((a) => `${a.textContent}→${a.getAttribute("href")}${a.classList.contains("doc-link-closed") ? " (closed)" : ""}`),
    );
  const openedBy = async (nth, how = {}) => {
    await page.locator('[data-note="talk"] .comment-entry-body a').nth(nth).click(how);
    await page.waitForTimeout(150);
    const opened = await page.evaluate(() => window.__said.talk.opened);
    return opened[opened.length - 1];
  };

  await page.click(box);
  await page.keyboard.type("see @budg");
  const offered = await poll(boxDocs);
  step("a name after the @ narrows the list to its document", JSON.stringify(offered) === JSON.stringify(["[Documents]", "budget in Library *"]), JSON.stringify(offered));
  await page.keyboard.press("Enter");
  await gone();
  const written = await page.$eval(box, (e) => e.value);
  const linked = await page.evaluate(() => window.__linked);
  step(
    "Enter picks: the box says the link a note would, from this document to that one, and its record is filed at once",
    written === "see [budget](../../Library/Money/budget.md) " &&
      JSON.stringify(linked) === JSON.stringify([{ path: "Library/Money/budget.md", record: { id: "../../Library/Money/budget.md", file: "f-budget" } }]),
    `${JSON.stringify(written)} ${JSON.stringify(linked)}`,
  );
  const noticesBefore = (await page.evaluate(() => window.__notices)).length;
  await page.keyboard.type("and @todo");
  const mine = await poll(boxDocs);
  step(
    "a document only its owner can open says so in the list",
    JSON.stringify(mine) === JSON.stringify(["[Documents]", "todo in My files: Only you can open it, on any device of yours. *"]),
    JSON.stringify(mine),
  );
  await page.keyboard.press("Tab");
  await gone();
  const notices = await page.evaluate(() => window.__notices);
  step(
    "picking it tells the author who can open it, as in the note",
    notices.length === noticesBefore + 1 && notices[notices.length - 1] === "Everyone who can read this note can see “todo”, but only you can open it.",
    JSON.stringify(notices.slice(noticesBefore)),
  );
  await page.keyboard.type("or [the web](https://example.com) or [by hand](board-plan-final.md)");
  await page.keyboard.press("Enter");
  const posted = await poll(async () => {
    const bodies = await page.$$eval('[data-note="talk"] .comment-entry-body', (els) => els.map((e) => e.innerHTML));
    return bodies.length === 4 ? bodies[3] : null;
  });
  step(
    "the reply shows each link to a document by its name; a link to the web stays the words it is",
    posted ===
      'see <a class="comment-link" href="../../Library/Money/budget.md">budget</a> and <a class="comment-link" href="../../My files/todo.md">todo</a> or [the web](https://example.com) or <a class="comment-link" href="board-plan-final.md">by hand</a>',
    JSON.stringify(posted),
  );
  await page.waitForTimeout(400);
  const now = await said("talk");
  step(
    "and the note's text holds the comment as it was written, still one comment",
    now.md.includes(": see [budget](../../Library/Money/budget.md) and [todo](<../../My files/todo.md>) or [the web](https://example.com) or [by hand](board-plan-final.md)<<}") &&
      (await page.$$eval('[data-note="talk"] .comment-card', (els) => els.length)) === 1,
    now.md.split("\n").find((l) => l.includes("{>>")),
  );
  const followed = await openedBy(0);
  const inTab = await openedBy(1, { modifiers: ["ControlOrMeta"] });
  step(
    "a click follows the link to its document",
    JSON.stringify(followed) === JSON.stringify({ href: "../../Library/Money/budget.md", closed: false }) && inTab?.href === "../../My%20files/todo.md",
    `${JSON.stringify(followed)} ${JSON.stringify(inTab)}`,
  );

  // The document is renamed and moved: the comment's words stay, and what
  // shows and where a click goes follow the file.
  await page.evaluate((docs) => window.__setDocs(docs), RENAMED.map((d) => (d.fileId === "f-budget" ? { ...d, path: "Library/Finance/budget-2027.md" } : d)));
  const moved = await poll(async () => {
    const links = await shownLinks();
    return links[0]?.startsWith("budget-2027") ? links : null;
  });
  const followedNow = await openedBy(0);
  const kept = await said("talk");
  step(
    "after a rename the link shows the document's name now and opens it where it is; the comment's words are not rewritten",
    moved?.[0] === "budget-2027→../../Library/Money/budget.md" &&
      followedNow?.href === "../../Library/Finance/budget-2027.md" &&
      kept.md.includes(": see [budget](../../Library/Money/budget.md) and "),
    `${JSON.stringify(moved)} ${JSON.stringify(followedNow)}`,
  );

  // The file is gone (deleted, or moved where this person can't see it).
  await page.evaluate((docs) => window.__setDocs(docs), RENAMED.filter((d) => d.fileId !== "f-budget"));
  const closed = await poll(async () => {
    const links = await shownLinks();
    return links[0]?.endsWith("(closed)") ? links : null;
  });
  const refused = await openedBy(0);
  step(
    "a link whose file can't be opened here is greyed, says its words as written, and is not followed by its path",
    closed?.[0] === "budget→../../Library/Money/budget.md (closed)" && JSON.stringify(refused) === JSON.stringify({ href: "../../Library/Money/budget.md", closed: true }),
    `${JSON.stringify(closed)} ${JSON.stringify(refused)}`,
  );
  await page.evaluate((docs) => window.__setDocs(docs), RENAMED);
  await poll(async () => (await shownLinks())[0] === "budget→../../Library/Money/budget.md");
}

/* ---------- A copy takes its mentions' people with it ---------- */
{
  await page.evaluate((sel) => {
    const p = [...document.querySelectorAll(`${sel} p`)].find((x) => x.textContent.startsWith("End line"));
    const range = document.createRange();
    range.selectNodeContents(p);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range);
  }, editor("talk"));
  await page.waitForTimeout(150);
  const copied = await page.evaluate((sel) => {
    const data = new DataTransfer();
    document.querySelector(sel).dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    window.__copied = data;
    return { text: data.getData("text/plain"), html: data.getData("text/html"), note: data.getData("application/x-doklin-note") };
  }, editor("talk"));
  const carried = copied.note ? JSON.parse(copied.note) : null;
  step(
    "a copy's text says @ and the names, and its people go beside the markdown for a note",
    copied.text.startsWith("End line @Zed Quill @Sam Lee @Sam Lee ") &&
      carried?.md.startsWith("End line @Zed Quill @Sam Lee @Sam Lee ") &&
      !carried.md.includes("doklin-records") &&
      carried.people.some((r) => r.id === "sam lee" && r.member === "m-4") &&
      carried.people.some((r) => r.id === "zed quill" && r.member === "m-6"),
    `${JSON.stringify(copied.text)} ${copied.note}`,
  );
  step("and nothing of who they are goes to other apps", ![copied.text, copied.html].some((v) => /m-4|m-6|person/.test(v)), `${copied.text} ${copied.html}`);
  await page.click(`${editor("other")} p:last-of-type`);
  await page.keyboard.press("End");
  await page.evaluate((sel) => {
    document.querySelector(sel).dispatchEvent(new ClipboardEvent("paste", { clipboardData: window.__copied, bubbles: true, cancelable: true }));
  }, editor("other"));
  await page.waitForTimeout(400);
  const pasted = await pillsOf("other");
  const other = await said("other");
  step(
    "pasted into another note, a mention of a name two people share still means who it meant",
    JSON.stringify(pasted) === JSON.stringify(["@Zed Quill=m-6", "@Sam Lee=m-4", "@Sam Lee=m-4"]) &&
      other.people["sam lee"] === "m-4" &&
      other.people["zed quill"] === "m-6",
    `${JSON.stringify(pasted)} ${JSON.stringify(other.people)}`,
  );
}

/* ---------- A name with a # or a ? ---------- */
// Written as it is, a # in a destination begins a heading and a ? a query:
// every destination the editor writes has them percent-encoded.
{
  await page.evaluate((docs) => window.__setDocs(docs), RENAMED.map((d) => (d.fileId === "f-notes" ? { ...d, path: "Library/Roadmap/Brief #5?.md" } : d)));
  const renamed = await poll(async () => (await linksOf("q1")).find((l) => l.words === "Brief #5?"));
  const now = await said("q1", "relinked");
  step(
    "a document renamed to a name with a # and a ?: its link writes them %23 and %3F, filed under the name",
    renamed?.href === "Brief %235%3F.md" && now.md.includes("[Brief #5?](<Brief %235%3F.md>)") && now.records["Brief #5?.md"] === "f-notes",
    `${JSON.stringify(renamed)} ${now.md.split("\n").find((l) => l.includes("Brief")) ?? ""}`,
  );
  await page.click(`${editor("q1")} a[href="Brief %235%3F.md"]`);
  const opened = await page.evaluate(() => window.__said.q1.opened.at(-1));
  step("and a click hands on that destination, which reads back as the name", JSON.stringify(opened) === JSON.stringify({ href: "Brief %235%3F.md", closed: false }), JSON.stringify(opened));

  await page.click(`${editor("q1")} p:last-of-type`);
  await page.keyboard.press("End");
  await page.keyboard.type(" @brief");
  await poll(async () => (await menu())?.[0]?.name === "Brief #5?");
  await page.keyboard.press("Enter");
  await poll(async () => !(await menu()));
  await page.waitForTimeout(400);
  const picked = await said("q1");
  const last = picked.md.split("\n").filter((l) => l.startsWith("Last")).join(" ");
  step("picked from the @ list, it is written the same way", last.endsWith("[Brief #5?](<Brief %235%3F.md>) "), JSON.stringify(last));
  await page.keyboard.press("ControlOrMeta+z");
  await page.evaluate((docs) => window.__setDocs(docs), RENAMED);
  await poll(async () => (await linksOf("q1")).some((l) => l.words === "notes"));
}

/* ---------- The iPhone's editor page, driven as the app drives it ---------- */
{
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 } });
  phone.on("pageerror", (e) => errors.push(`phone: ${e.message}`));
  await phone.addInitScript(() => {
    window.doklinMessages = [];
  });
  await phone.goto(`http://localhost:${PORT}/src/ios-editor/index.html`);
  await poll(() => phone.evaluate(() => window.doklinMessages.some((m) => m.kind === "ready")));
  const meta = [
    '{"doklin":"meta","v":1}',
    '{"t":"link","id":"../GTM/launch-plan.md","file":"f-launch"}',
    '{"t":"link","id":"gone.md","file":"f-gone"}',
  ].join("\n");
  await phone.evaluate(
    (meta) =>
      window.doklin.load({
        markdown: "# Phone\n\nSee [launch-plan](../GTM/launch-plan.md) and [gone](gone.md).\n",
        base: "/doc/Library/Roadmap/",
        meta,
        note: "Library/Roadmap/phone.md",
        documents: [
          { path: "Library/GTM/launch-plan-v2.md", fileId: "f-launch", section: null },
          { path: "Library/Roadmap/phone.md", fileId: "f-phone", section: null },
        ],
        recent: [],
        workspace: "Acme",
        people: null,
        readers: null,
        shares: {},
        block: null,
        prefix: null,
        tags: [],
        drive: null,
      }),
    meta,
  );
  const loaded = await phone.evaluate(() => window.doklinMessages.find((m) => m.kind === "loaded"));
  step(
    "the iPhone's editor hands back the note as a save writes it, with its records",
    loaded?.markdown === "# Phone\n\nSee [launch-plan-v2](../GTM/launch-plan-v2.md) and [gone](gone.md).\n" &&
      JSON.stringify(loaded.links) === JSON.stringify([["../GTM/launch-plan-v2.md", "f-launch"], ["gone.md", "f-gone"]]),
    JSON.stringify(loaded),
  );
  const closed = await phone.$$eval("#editor a .doc-link-closed", (els) => els.map((e) => e.textContent));
  step("and greys the link it can't open", JSON.stringify(closed) === JSON.stringify(["gone"]), JSON.stringify(closed));
  await phone.evaluate(() =>
    window.doklin.documents([
      { path: "Library/GTM/launch.md", fileId: "f-launch", section: null },
      { path: "Library/Roadmap/phone.md", fileId: "f-phone", section: null },
    ]),
  );
  const relinked = await poll(() => phone.evaluate(() => window.doklinMessages.find((m) => m.kind === "relinked")));
  const now = await phone.evaluate(() => window.doklin.markdown());
  step(
    "a rename while it is open is said as a relink, and is what a write holds",
    relinked?.markdown.includes("[launch](../GTM/launch.md)") &&
      now?.markdown === relinked.markdown &&
      JSON.stringify(now.links) === JSON.stringify(relinked.links),
    JSON.stringify(relinked),
  );
  await phone.evaluate(() =>
    window.doklin.documents([
      { path: "Library/GTM/Brief #5?.md", fileId: "f-launch", section: null },
      { path: "Library/Roadmap/phone.md", fileId: "f-phone", section: null },
    ]),
  );
  const hashed = await poll(() => phone.evaluate(() => window.doklinMessages.filter((m) => m.kind === "relinked")[1]));
  step(
    "renamed to a name with a # and a ?, its link writes them %23 and %3F, filed under the name",
    hashed?.markdown.includes("[Brief #5?](<../GTM/Brief %235%3F.md>)") && hashed.links.some(([id, file]) => id === "../GTM/Brief #5?.md" && file === "f-launch"),
    JSON.stringify(hashed),
  );

  // People: the page is handed whom the note can mention and who can open
  // it, shows a recorded mention as a pill, and hands back its record; a
  // pick of somebody who can't open the note is told to the app with who.
  const people = [
    { id: "m-1", name: "Maya Chen", gone: false },
    { id: "m-2", name: "Bo Li", gone: false },
  ];
  await phone.evaluate(
    (people) =>
      window.doklin.load({
        markdown: "# Phone\n\nAsk @Maya C.\n\nEnd\n",
        base: "/doc/My%20files/",
        meta: '{"doklin":"meta","v":1}\n{"t":"person","id":"maya c","member":"m-1"}\n',
        note: "My files/phone.md",
        name: "phone",
        documents: [{ path: "My files/phone.md", fileId: "f-phone", section: "p-me" }],
        recent: [],
        workspace: "Acme",
        people,
        readers: ["m-1"],
        shares: {},
        block: null,
        prefix: null,
        naming: false,
        tags: [],
        drive: null,
      }),
    people,
  );
  const mentioned = await poll(() => phone.evaluate(() => window.doklinMessages.filter((m) => m.kind === "loaded")[1]));
  const phonePills = await phone.$$eval("#editor .person-pill", (els) => els.map((e) => e.textContent));
  step(
    "the iPhone's editor shows a mention as a pill and hands back its record",
    mentioned?.markdown === "# Phone\n\nAsk @Maya Chen.\n\nEnd\n" &&
      JSON.stringify(mentioned.people) === JSON.stringify([["maya chen", "m-1"]]) &&
      JSON.stringify(phonePills) === JSON.stringify(["@Maya Chen"]),
    `${JSON.stringify(mentioned)} ${JSON.stringify(phonePills)}`,
  );
  await phone.click("#editor .ProseMirror p:last-of-type");
  await phone.keyboard.press("End");
  await phone.keyboard.type(" @bo");
  const phoneRows = await poll(() =>
    phone.evaluate(() => {
      const el = [...document.querySelectorAll(".doc-mention-menu")].find((m) => !m.hidden);
      const rows = el ? [...el.querySelectorAll(".row .name")].map((r) => r.textContent) : [];
      return rows.length > 0 ? rows : null;
    }),
  );
  await phone.keyboard.press("Enter");
  const notice = await poll(() => phone.evaluate(() => window.doklinMessages.find((m) => m.kind === "notice")));
  step(
    "its @ list offers people, and a pick of somebody who can't open the note tells the app who",
    JSON.stringify(phoneRows) === JSON.stringify(["Bo Li"]) &&
      notice?.message === "Bo Li can't open this. Share it?" &&
      notice.share === "m-2",
    `${JSON.stringify(phoneRows)} ${JSON.stringify(notice)}`,
  );

  // A document in a private library: the page is handed the libraries
  // this person is in, so the list names the one a document is in, and a
  // pick from a note everyone reads says who can open it. Renamed while the
  // note is open, the list calls it what it is called now.
  const inLibrary = {
    markdown: "# Phone\n\nEnd\n",
    base: "/doc/Library/",
    meta: null,
    note: "Library/phone.md",
    name: "phone",
    documents: [
      { path: "Library/phone.md", fileId: "f-phone", section: null },
      { path: "Founders/terms.md", fileId: "f-terms", section: "s-found" },
    ],
    recent: [],
    workspace: "Acme",
    people: null,
    readers: null,
    shares: { "s-found": { name: "Founders", alone: false, library: true } },
    block: null,
    prefix: null,
    naming: false,
    tags: [],
    drive: null,
  };
  const loads = await phone.evaluate(() => window.doklinMessages.filter((m) => m.kind === "loaded").length);
  await phone.evaluate((input) => window.doklin.load(input), inLibrary);
  await poll(() => phone.evaluate((n) => window.doklinMessages.filter((m) => m.kind === "loaded").length > n, loads));
  const offered = () =>
    poll(() =>
      phone.evaluate(() => {
        const el = [...document.querySelectorAll(".doc-mention-menu")].find((m) => !m.hidden);
        const rows = el ? [...el.querySelectorAll(".row")].map((r) => `${r.querySelector(".name")?.textContent}: ${r.querySelector(".who")?.textContent}`) : [];
        return rows.length > 0 ? rows : null;
      }),
    );
  await phone.click("#editor .ProseMirror p:last-of-type");
  await phone.keyboard.press("End");
  await phone.keyboard.type(" @ter");
  const libraryRows = await offered();
  const noticed = await phone.evaluate(() => window.doklinMessages.filter((m) => m.kind === "notice").length);
  await phone.keyboard.press("Enter");
  const libraryNotice = await poll(() => phone.evaluate((n) => window.doklinMessages.filter((m) => m.kind === "notice")[n], noticed));
  step(
    "a document in a private library is offered by the library's name, and a pick says who can open it",
    JSON.stringify(libraryRows) === JSON.stringify(["terms: Only the people in “Founders” can open it."]) &&
      libraryNotice?.message === "Everyone who can read this note can see “terms”, but only the people in “Founders” can open it." &&
      libraryNotice.share === null,
    `${JSON.stringify(libraryRows)} ${JSON.stringify(libraryNotice)}`,
  );
  await phone.evaluate(() =>
    window.doklin.people({ people: null, readers: null, shares: { "s-found": { name: "Partners", alone: false, library: true } } }),
  );
  await phone.keyboard.type(" @ter");
  const renamedRows = await offered();
  await phone.keyboard.press("Escape");
  step(
    "and by its new name once it is renamed, while the note is open",
    JSON.stringify(renamedRows) === JSON.stringify(["terms: Only the people in “Partners” can open it."]),
    JSON.stringify(renamedRows),
  );

  // A note's tags under its title, read from the block the page holds; a
  // block changed elsewhere is what a write puts back from then on.
  const list = [
    { name: "Status", values: ["Todo", "Doing"] },
    { name: "priority", values: ["p1"] },
  ];
  await phone.evaluate(
    (tags) =>
      window.doklin.load({
        markdown: "---\nstatus: doing\nowner: Ada\n---\n# Tagged\n",
        base: "/doc/Library/",
        meta: null,
        note: "Library/Tagged.md",
        name: "Tagged",
        documents: [],
        recent: [],
        workspace: "Acme",
        people: null,
        readers: null,
        shares: {},
        block: null,
        prefix: null,
        naming: false,
        tags,
        drive: null,
      }),
    list,
  );
  const chips = () =>
    phone.$$eval(".dk-note-tags .tag-chip", (els) => els.map((e) => `${e.textContent}${e.classList.contains("is-unknown") ? " (unknown)" : ""}`));
  const shown = await chips();
  step("the iPhone's editor shows the note's tags under its title", JSON.stringify(shown) === JSON.stringify(["StatusDoing"]), JSON.stringify(shown));
  await phone.evaluate((tags) => window.doklin.head({ head: "---\nstatus: Done\npriority: p1\n---\n", tags }), list);
  const after = await chips();
  const written = await phone.evaluate(() => window.doklin.markdown());
  step(
    "and takes a block changed elsewhere, for its chips and its writes",
    JSON.stringify(after) === JSON.stringify(["StatusDone (unknown)", "priorityp1"]) &&
      written?.markdown === "---\nstatus: Done\npriority: p1\n---\n# Tagged\n",
    `${JSON.stringify(after)} ${JSON.stringify(written)}`,
  );
  await phone.close();
}

step("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
