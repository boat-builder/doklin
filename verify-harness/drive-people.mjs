// Drives mentions of people through the whole app in Chromium (cloud.html
// boots the REAL <App/> over an IPC stub; `?sections` is a connected
// workspace with a My files, a folder shared with Bob, and what Carol
// shared). The editor's own behaviour (the pill, the list, dates, a
// comment's box) is drive-doclinks.mjs's; this is what the app does with it:
// the people it hands the `@` list are the workspace's (no agent, nobody
// removed), those who can open the note first — in a private library, the
// people in it; opening the list asks for
// them anew; picking somebody who can't open the note offers Share, which
// opens the Share dialog with them entered; a save writes the mention's
// record into the note's sidecar; a person picked in a comment's box is
// warned about and recorded the same way; and a note reads back with each
// mention as its record says.
import { chromium } from "playwright";
import { existsSync } from "node:fs";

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
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const tid = (name) => page.locator(`[data-testid="${name}"]`);
const row = (path) => page.locator(`[data-tree-path="${path}"]`);
const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((k) => k.cmd === c).map((k) => k.args), cmd);
const file = (path) => page.evaluate((p) => window.__fs.get(p) ?? null, path);
const toasts = () =>
  page.locator(".toast").evaluateAll((els) =>
    els.map((el) => ({ text: el.querySelector(".toast-text").textContent, actions: [...el.querySelectorAll(".toast-btn")].map((b) => b.textContent) })),
  );
const noToast = async () => {
  for (const close of await page.locator(".toast-close").all()) await close.click().catch(() => {});
  await poll(async () => (await page.locator(".toast").count()) === 0);
};
// The `@` list on screen: its groups, rows, and the line between the people
// who can open the note and the rest.
const listed = () =>
  page.evaluate(() => {
    const el = [...document.querySelectorAll(".doc-mention-menu:not(.for-comment)")].find((m) => !m.hidden);
    if (!el) return null;
    return [...el.children].map((c) =>
      c.classList.contains("group")
        ? `[${c.textContent}]`
        : c.classList.contains("rule")
          ? "—"
          : `${c.querySelector(".name")?.textContent ?? c.textContent}${c.querySelector(".where")?.textContent === "can't open this" ? " · can't" : ""}`,
    );
  });
const people = (rows) => {
  const from = rows.indexOf("[People]");
  const to = rows.indexOf("[Documents]");
  return from < 0 ? [] : rows.slice(from + 1, to < 0 ? undefined : to);
};
const EDITOR = ".milkdown .ProseMirror";
const open = async (path) => {
  await row(path).click();
  await poll(() => page.evaluate((p) => JSON.parse(localStorage.getItem("doklin:session")).sessions["/docs"].tabs.some((t) => t.path === p), path));
  await poll(async () => (await page.locator(EDITOR).count()) >= 1);
};
const atEnd = async () => {
  await page.locator(`${EDITOR} p`).last().click();
  await page.keyboard.press("End");
};
const pills = () => page.locator(`${EDITOR} .person-pill`).evaluateAll((els) => els.map((e) => `${e.textContent}=${e.getAttribute("data-person")}`));

await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html?sections`);
await poll(async () => (await tid("bell").count()) === 1);

/* 1 — a note in My files: only its person can open it. */
await open("/docs/My files/plan.md");
const before = (await calls("cloud_directory")).length;
await atEnd();
await page.keyboard.type(" @");
const mine = await poll(listed);
step(
  "the @ list offers the workspace's people: who can open the note, a line, the rest; no agent, nobody removed",
  JSON.stringify(people(mine)) === JSON.stringify(["Sherin", "—", "Bob · can't", "Carol · can't"]) && mine[0] === "[Date]" && mine.includes("[Documents]"),
  JSON.stringify(mine),
);
const asks = await calls("cloud_directory");
step(
  "the people are read as the engine holds them, and asked for anew when the list opens",
  before >= 1 && asks.slice(0, before).every((a) => a.fresh === false) && asks.at(-1).fresh === true,
  JSON.stringify(asks.map((a) => a.fresh)),
);

/* 2 — picking somebody who can't open it: the pill, and a way to share. */
await page.keyboard.type("bo");
await poll(async () => JSON.stringify(people((await listed()) ?? [])) === JSON.stringify(["Bob · can't"]));
await page.keyboard.press("Enter");
const warned = await poll(async () => {
  const shown = await toasts();
  return shown.length === 1 ? shown : null;
});
step(
  "picking somebody who can't open the note mentions them, and offers to share it",
  JSON.stringify(warned) === JSON.stringify([{ text: "Bob can't open this. Share it?", actions: ["Share"] }]) &&
    JSON.stringify(await pills()) === JSON.stringify(["@Bob=m-bob"]),
  `${JSON.stringify(warned)} ${JSON.stringify(await pills())}`,
);
await page.locator(".toast-btn", { hasText: "Share" }).click();
await poll(async () => (await tid("share-dialog").count()) === 1);
await poll(async () => (await tid("share-pick-m-bob").count()) === 1);
step(
  "Share opens the Share dialog on the note, with that person entered and nothing shared yet",
  (await tid("share-dialog").getAttribute("aria-label")) === "Share “plan”" &&
    (await tid("share-pick-m-bob").isChecked()) &&
    !(await tid("share-pick-m-carol").isChecked()) &&
    (await calls("cloud_share")).length === 0,
  await tid("share-dialog").getAttribute("aria-label"),
);
await tid("share-submit").click();
await poll(async () => (await calls("cloud_share")).length === 1);
const shared = (await calls("cloud_share"))[0];
step(
  "sharing it there shares the note with them",
  shared.path === "/docs/My files/plan.md" && JSON.stringify(shared.members) === JSON.stringify(["m-bob"]),
  JSON.stringify(shared),
);
await page.locator(".modal-close").click();
await poll(async () => (await tid("share-dialog").count()) === 0);
await noToast();

/* 3 — the save: the text says @ and the name, the sidecar who it is. */
const saved = await poll(async () => {
  const meta = await file("/docs/My files/plan.meta.jsonl");
  return meta?.includes('"t":"person"') ? meta : null;
});
const text = await file("/docs/My files/plan.md");
step(
  "a save writes @ and the name into the note, and whom it means into its sidecar",
  text.includes("Mine, for now. @Bob") && saved.includes('{"t":"person","id":"bob","member":"m-bob"}'),
  `${JSON.stringify(text)} ${saved}`,
);

/* 4 — now that it is shared with Bob, Bob is above the line. */
await atEnd();
await page.keyboard.type(" @");
const now = await poll(listed);
await page.keyboard.press("Escape");
step(
  "once it is shared with them they are among those who can open it",
  JSON.stringify(people(now)) === JSON.stringify(["Bob", "Sherin", "—", "Carol · can't"]),
  JSON.stringify(people(now)),
);

/* 5 — a note in Library: everyone can open it, and nothing is said. */
await open("/docs/Library/notes.md");
await atEnd();
await page.keyboard.type(" @car");
await poll(async () => (await listed())?.includes("Carol"));
await page.keyboard.press("Enter");
await poll(async () => (await pills()).length === 1);
await new Promise((r) => setTimeout(r, 300));
step(
  "in Library everyone can open a note: a mention is written with nothing said",
  JSON.stringify(await pills()) === JSON.stringify(["@Carol=m-carol"]) && (await toasts()).length === 0,
  JSON.stringify(await toasts()),
);

/* 5b — a note in a private library: the people in it can open it and
       nobody else, so somebody outside it is offered below the line, and
       picking them offers to share the note with them. */
await open("/docs/Founders/cap-table.md");
await atEnd();
await page.keyboard.type(" @");
const inLibrary = await poll(listed);
await page.keyboard.type("bo");
await poll(async () => JSON.stringify(people((await listed()) ?? [])) === JSON.stringify(["Bob · can't"]));
await page.keyboard.press("Enter");
const libraryWarned = await poll(async () => {
  const shown = await toasts();
  return shown.length === 1 ? shown : null;
});
step(
  "in a private library the people in it can open a note and nobody else: somebody outside it is below the line, and picking them offers to share the note",
  JSON.stringify(people(inLibrary)) === JSON.stringify(["Carol", "Sherin", "—", "Bob · can't"]) &&
    JSON.stringify(libraryWarned) === JSON.stringify([{ text: "Bob can't open this. Share it?", actions: ["Share"] }]),
  `${JSON.stringify(people(inLibrary))} ${JSON.stringify(libraryWarned)}`,
);
await noToast();

/* 6 — a comment's box: the same people, the same warning, the record. */
await page.evaluate(() => {
  window.__fs.set("/docs/My files/journal.md", "# Journal\n\n{==Work==}{>>#talk1<<} here.\n");
  window.__fs.set(
    "/docs/My files/journal.meta.jsonl",
    '{"doklin":"meta","v":1}\n{"t":"mthread","id":"talk1","comments":[{"author":"Sherin","at":1700000000000,"body":"first"}]}\n',
  );
});
await open("/docs/My files/journal.md");
await poll(async () => (await page.locator(".comment-card").count()) === 1);
await page.locator(".comment-card").click();
const box = page.locator(".comment-reply-composer textarea");
await poll(async () => (await box.count()) === 1);
await box.click();
await page.keyboard.type("@car");
await poll(async () => (await page.locator(".doc-mention-menu.for-comment").count()) === 1);
await page.keyboard.press("Enter");
const boxWarned = await poll(async () => {
  const shown = await toasts();
  return shown.length === 1 ? shown : null;
});
await page.keyboard.type("please look");
await page.keyboard.press("Enter");
const reply = await poll(async () => {
  const meta = await file("/docs/My files/journal.meta.jsonl");
  return meta?.includes("please look") ? meta : null;
});
const bodies = await page.locator(".comment-entry-body").evaluateAll((els) => els.map((e) => e.innerHTML));
step(
  "somebody picked in a comment's box is warned about the same way, and recorded with the comment",
  JSON.stringify(boxWarned) === JSON.stringify([{ text: "Carol can't open this. Share it?", actions: ["Share"] }]) &&
    reply.includes('"body":"@Carol please look"') &&
    reply.includes('{"t":"person","id":"carol","member":"m-carol"}') &&
    bodies.at(-1) === '<span class="person-pill" data-person="m-carol">@Carol</span> please look',
  `${JSON.stringify(boxWarned)} ${reply} ${JSON.stringify(bodies)}`,
);
step(
  "a comment written in a workspace is signed by its person, as the domain names them, not by the Mac",
  /"author":"Sherin","at":\d+,"body":"@Carol please look"/.test(reply),
  reply,
);
await noToast();

/* 7 — read back: a mention is whoever its record says, shown by the name
      they have now, and opening the note writes nothing. */
await page.evaluate(() =>
  window.__fs.set("/docs/My files/plan.meta.jsonl", '{"doklin":"meta","v":1}\n{"t":"person","id":"bob","member":"m-carol"}\n'),
);
const writes = await page.evaluate(() => window.__writes.length);
await open("/docs/My files/plan.md");
const readBack = await poll(async () => {
  const shown = await pills();
  return shown.length === 1 && shown[0].endsWith("m-carol") ? shown : null;
});
await new Promise((r) => setTimeout(r, 1500));
step(
  "a note reads back with its mention as the record says, under that person's name now, and opening it writes nothing",
  JSON.stringify(readBack) === JSON.stringify(["@Carol=m-carol"]) && (await page.evaluate(() => window.__writes.length)) === writes,
  `${JSON.stringify(readBack)} writes: ${writes} → ${await page.evaluate(() => window.__writes.length)}`,
);

step("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
