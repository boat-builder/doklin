// Drives the agents Doklin calls through the whole app in Chromium
// (cloud.html boots the REAL <App/> over an IPC stub whose domain keeps
// webhooks as real state): an agent's row, its webhook set up in three steps
// with a wrong address and a refused key said under the fields, the folders
// it is called about, how many calls a day, the address and key tested and
// changed, a pause and what puts it right, and what an owner sees of
// somebody else's. Then in the comments: the `@` list with one's own agents,
// a tag shown as a pill, the line under it as the call goes, one that was
// not delivered tried again, a refused key leading to the agent's page, and
// the agent's answer marked as an agent's. What each line says is held in
// webhooks.test.mjs; the domain's side in cloud-worker/test/run.mjs.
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
const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
const page = await context.newPage();
page.setDefaultTimeout(5000);
page.on("pageerror", (e) => step("no page error", false, e.message));

const BOT = "a-11111111"; // Review bot
const tid = (name) => page.locator(`[data-testid="${name}"]`);
const text = async (name) => (await tid(name).first().textContent()).replace(/\s+/g, " ").trim();
const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((k) => k.cmd === c).map((k) => k.args), cmd);
const lastAsk = async () => (await calls("cloud_webhook")).at(-1).ask;
const shows = (name) => poll(async () => (await tid(name).count()) >= 1);
const gone = (name) => poll(async () => (await tid(name).count()) === 0);
const says = (name, what) => poll(async () => (await text(name)).includes(what));
const shot = (name) => page.locator(".cloud-window").screenshot({ path: `${SHOTS}webhooks-${name}.png` });
const openAgents = async () => {
  await page.locator(".settings-fab").click();
  await tid("settings-cloud").click();
  await tid("cloud-page-agents").click();
  await shows(`agent-${BOT}`);
};
/** An agent's own page, from the list, and its webhook's from there. */
const openAgent = async (id = BOT) => {
  await tid(`agent-${id}`).click();
  await shows("agent-page");
};
const openHook = async () => {
  await openAgent();
  await tid("agent-webhook").click();
};
/** From the webhook's page, by the agent's own, to the list. */
const backToList = async () => {
  await tid("webhook-back").click();
  await shows("agent-page");
  await tid("agent-back").click();
  await shows(`agent-${BOT}`);
};
const closeCloud = async () => {
  await page.keyboard.press("Escape");
  await poll(async () => (await page.locator(".cloud-window").count()) === 0);
};
const patchHook = (patch, more = {}) =>
  page.evaluate(
    ([id, p, m]) => {
      const { byAgent } = window.__cloud.webhooks;
      byAgent[id] = { ...byAgent[id], ...m, webhook: { ...byAgent[id].webhook, ...p } };
    },
    [BOT, patch, more],
  );

await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html?sections`);
await poll(async () => (await tid("bell").count()) === 1);
// It is whoever's this Mac is.
await page.evaluate((id) => {
  const { agents, people } = window.__cloud;
  agents.list = agents.list.map((a) => (a.id === id ? { ...a, memberId: people.me } : a));
}, BOT);

/* 1 — the row of an agent with none, and the first step. */
await openAgents();
const none = await text(`agent-${BOT}`);
await shot("01-agents");
await tid("agents-whose-others").click();
await openAgent("a-22222222");
const theirs = (await tid("agent-webhook").count()) + (await tid("agent-called").count());
await tid("agent-back").click();
await tid("agents-whose-mine").click();
await openAgent();
step(
  "one's own agent can have a webhook set up, on its page; somebody else's can't",
  (await text("agent-webhook")) === "Set up webhook" && (await tid("agent-called").count()) === 0 && !none.includes("Called at") && theirs === 0,
  none,
);
await shot("01b-agent");
await tid("agent-webhook").click();
await shows("webhook-step-1");
await says("cloud-page-title", "Set up a webhook");
const services = await page.locator(".webhook-service .integ-row-title").allTextContents();
step(
  "the first step lists the services as the domain names them, under what a webhook is for and over what is sent",
  JSON.stringify(services) === JSON.stringify(["Grok Bot", "Claude", "Another address"]) &&
    (await text("webhook-head")).includes("So Doklin can call Review bot when you tag it, or when files change.") &&
    (await text("webhook-sends")).endsWith("Never what a file says."),
  JSON.stringify(services),
);
await shot("02-service");

/* 2 — the lines it is given. */
await tid("webhook-service-grok").click();
await shows("webhook-ready");
await tid("webhook-copy-lines").click();
const copied = await page.evaluate(() => navigator.clipboard.readText());
step(
  "the second says what to do with the lines, and copies them whole",
  (await text("webhook-step-2")).includes("Get the routine ready") && copied === (await tid("webhook-lines").textContent()) && copied.includes("doklin") && (await tid("webhook-login-make").count()) === 0,
  copied.slice(0, 60),
);
await shot("03-ready");
await tid("webhook-next").click();

/* 3 — the address and the key: nothing answers, the key is refused, taken. */
await shows("webhook-line");
const save = tid("webhook-save");
const asleep = await save.isDisabled();
await tid("webhook-url").fill("https://nobody.example.com/x");
await tid("webhook-key").fill("k-1");
await save.click();
await says("webhook-line-error", "Nothing answered at nobody.example.com");
await tid("webhook-url").fill("https://hooks.example.com/routines/7f3ac21e");
await tid("webhook-key").fill("bad");
await save.click();
await says("webhook-line-error", "Grok Bot refused the key");
await shot("04-refused");
step(
  "an address nothing answers at, and a key that is refused, are said under the fields and nothing is set up",
  asleep && (await tid("webhook-key").evaluate((field) => field.type === "text" && getComputedStyle(field).webkitTextSecurity === "disc")) && (await page.evaluate((id) => !window.__cloud.webhooks.byAgent[id]?.webhook, BOT)),
);
await tid("webhook-key").fill("rt-good");
await save.click();
await shows("webhook-taken");
const made = (await calls("cloud_webhook")).filter((a) => a.ask.do === "set").at(-1);
step(
  "once the test call is taken it is set up, and says it can be tagged now",
  (await text("webhook-badge")) === "Webhook on" &&
    (await text("cloud-page-title")).startsWith("Review bot") &&
    (await text("webhook-head")).includes("Called at Grok Bot") &&
    (await text("webhook-taken")).includes("You can tag Review bot in a comment on any note now.") &&
    JSON.stringify(made.ask) === JSON.stringify({ do: "set", service: "grok", url: "https://hooks.example.com/routines/7f3ac21e", key: "rt-good" }) &&
    !(await page.content()).includes("rt-good"),
  JSON.stringify(made),
);
await shot("05-set-up");

/* 4 — a folder it is called about. */
await tid("webhook-add-folder").click();
await shows("webhook-adding");
const before = await tid("webhook-folder-save").isDisabled();
await tid("folder-find").fill("library");
const offered = await tid("folders").locator("li").allTextContents();
await tid("folders").locator("li button", { hasText: /^Library/ }).first().click();
await says("webhook-added-line", "12 files were added here in the last 30 days.");
await tid("webhook-kind-changed").check();
await shot("06-add-folder");
await tid("webhook-folder-save").click();
await shows("webhook-folder");
const followed = await lastAsk();
step(
  "a folder is chosen of those there are, the whole of Library too, with how many files that would be; Added is ticked first",
  before && offered.length > 0 && !offered.some((o) => o.includes("new")) && JSON.stringify(followed) === JSON.stringify({ do: "follow", space: "", dir: "", added: true, changed: true, removed: false }),
  `${JSON.stringify(offered)} ${JSON.stringify(followed)}`,
);
const folderRow = tid("webhook-folder").first();
await folderRow.locator('[data-testid="webhook-folder-changed"]').click();
await poll(async () => (await folderRow.locator('[data-testid="webhook-folder-changed"]').isChecked()) === false);
step(
  "its boxes change it at once, and the last one ticked can't be unticked",
  (await lastAsk()).changed === false && (await folderRow.locator('[data-testid="webhook-folder-added"]').isDisabled()) && (await folderRow.textContent()).includes("can open it"),
  await folderRow.textContent(),
);

/* 5 — how many a day, a test, a new key. */
await tid("webhook-most-pick").selectOption("100");
await poll(async () => (await lastAsk()).most === 100);
const tall = async (name) => (await tid(name).boundingBox()).height;
step("the menu is as tall as the buttons near it", Math.abs((await tall("webhook-most-pick")) - (await tall("webhook-test"))) < 1, `${await tall("webhook-most-pick")} and ${await tall("webhook-test")}`);
await tid("webhook-test").click();
await says("webhook-said", "Grok Bot answered.");
await tid("webhook-update-key").click();
await tid("webhook-key").fill("rt-new");
await tid("webhook-save").click();
await gone("webhook-line");
const rekeyed = await lastAsk();
step(
  "how many calls a day, a test, and a new key for the address it has, which is not asked for again",
  JSON.stringify(rekeyed) === JSON.stringify({ do: "set", service: "grok", url: null, key: "rt-new" }) && (await text("webhook-line-row")).includes("hooks.example.com"),
  JSON.stringify(rekeyed),
);

/* 6 — the calls, and a pause. */
await patchHook(
  { most: 30, today: 30, paused: "limit", pausedAt: Date.now() },
  {
    waiting: 6,
    recent: [
      { id: "c-1", kind: "files", state: "sent", at: Date.now(), added: 4, changed: 0, removed: 0, folder: { space: "", dir: "" } },
      { id: "c-2", kind: "tag", state: "failed", why: "down", at: Date.now() - 86_400_000, note: { space: "", file: "f-none" }, thread: "t", comment: 1000 },
    ],
  },
);
await backToList();
await says(`agent-webhook-line-${BOT}`, "Calls about files are paused");
await shot("07-row-paused");
await openHook();
await shows("webhook-trouble");
await shot("08-paused");
const paused = await text("webhook-trouble");
const listed = await page.locator('[data-testid="webhook-call"]').allTextContents();
await tid("webhook-fix").click();
await gone("webhook-trouble");
step(
  "a pause says why and what waits, the last calls what became of each, and Resume ends it",
  paused.includes("Review bot was called about files 30 times today. 6 files are waiting") &&
    listed[0].startsWith("4 files added in LibraryDelivered") &&
    listed[1].startsWith("Tagged in a noteNot delivered") &&
    (await lastAsk()).do === "resume" &&
    (await text("webhook-badge")) === "Webhook on",
  `${paused} ${JSON.stringify(listed)}`,
);
await patchHook({ paused: "key", pausedAt: Date.now() });
await tid("webhook-back").click();
await tid("agent-webhook").click();
await shows("webhook-trouble");
await shot("09-key-refused");
await tid("webhook-key").fill("rt-newer");
await tid("webhook-save").click();
await gone("webhook-trouble");
step("a refused key has its field in the banner, and a new one ends it", (await text("webhook-badge")) === "Webhook on");
await tid("webhook-back").click();
await says("agent-called", "Called at Grok Bot when you tag it, and about 1 folder");
await tid("agent-back").click();
await says(`agent-webhook-line-${BOT}`, "Called at Grok Bot when you tag it, and about 1 folder");

/* 7 — somebody else's, to an owner. */
await page.evaluate(() => {
  window.__cloud.webhooks.byAgent["a-22222222"] = { webhook: { service: "claude", name: "Claude", folders: [] }, waiting: 0, recent: [] };
});
await closeCloud();
await openAgents();
await tid("agents-whose-others").click();
await shows("agent-webhook-line-a-22222222");
const theirLine = await text("agent-webhook-line-a-22222222");
await shot("10-agents-called");
await openAgent("a-22222222");
step("an owner is told which service somebody else's is called at, and no more", theirLine === "Called at Claude" && (await text("agent-called")) === "Called at Claude" && (await tid("agent-webhook").count()) === 0);
await closeCloud();

/* 8 — a tag in a comment. */
const EDITOR = ".milkdown .ProseMirror";
const NOTE = "/docs/My files/journal.md";
const row = (path) => page.locator(`[data-tree-path="${path}"]`);
const file = (path) => page.evaluate((p) => window.__fs.get(p) ?? null, path);
await page.evaluate((note) => {
  window.__fs.set(note, "# Journal\n\n{==Work==}{>>#talk1<<} here.\n");
  window.__fs.set(
    note.replace(/\.md$/, ".meta.jsonl"),
    '{"doklin":"meta","v":1}\n{"t":"mthread","id":"talk1","comments":[{"author":"Carol","at":1700000000000,"body":"@Review bot is this right?"}]}\n',
  );
}, NOTE);
await row(NOTE).click();
await poll(async () => (await page.locator(".comment-card").count()) === 1);
await page.locator(".comment-card").click();
const box = page.locator(".comment-reply-composer textarea");
await poll(async () => (await box.count()) === 1);
step("a teammate who writes its name tags nobody: plain words, and no line", (await page.locator(".comment-card .person-pill").count()) === 0 && (await calls("cloud_agent_tags")).length === 0);
const menu = () =>
  page.evaluate(() => {
    const el = [...document.querySelectorAll(".doc-mention-menu")].find((m) => !m.hidden);
    return el ? [...el.children].filter((c) => !c.classList.contains("rule")).map((c) => (c.classList.contains("group") ? `[${c.textContent}]` : c.querySelector(".name")?.textContent ?? c.textContent)) : null;
  });
const agentsIn = (rows) => {
  const from = rows?.indexOf("[Your agents]") ?? -1;
  return from < 0 ? [] : rows.slice(from + 1, rows.findIndex((r, i) => i > from && r.startsWith("[")));
};
await box.click();
await page.keyboard.type("@");
const all = await poll(menu);
await page.keyboard.type("rev");
const found = await poll(async () => ((await menu())?.includes("Review bot") ? menu() : null));
await page.screenshot({ path: `${SHOTS}webhooks-11-list.png` });
step(
  "the list in a comment's box has one's own agents that can be called, after the people",
  JSON.stringify(agentsIn(all)) === JSON.stringify(["Review bot"]) && all.indexOf("[People]") < all.indexOf("[Your agents]"),
  `${JSON.stringify(all)} ${JSON.stringify(found)}`,
);
while (!(await page.evaluate(() => document.querySelector(".doc-mention-menu .row.selected")?.dataset.kind === "agent"))) await page.keyboard.press("ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("check this, please");
await page.keyboard.press("Enter");
const line = () => tid("comment-tag-line").allTextContents();
const sending = await poll(async () => ((await line())[0]?.startsWith("Sending to Review bot") ? line() : null), 3000, 20);
await poll(async () => (await line())[0]?.startsWith("Sent to Review bot. Only you see this."));
await page.screenshot({ path: `${SHOTS}webhooks-12-sent.png` });
const said = (await calls("cloud_agent_tag"))[0];
const meta = await poll(async () => ((await file(NOTE.replace(/\.md$/, ".meta.jsonl")))?.includes("check this, please") ? file(NOTE.replace(/\.md$/, ".meta.jsonl")) : null));
step(
  // A record's times are whole seconds; the domain matches by those.
  "posting it calls the agent: a pill, the line as it goes, the comment's own thread and time, and nothing but words in the note's record",
  sending.length === 1 &&
    said.path === NOTE &&
    said.agent === BOT &&
    said.thread === "talk1" &&
    meta.includes(`"at":${Math.floor(said.comment / 1000) * 1000},"body":"@Review bot check this, please"`) &&
    !meta.includes(BOT) &&
    (await page.locator(".comment-entry .person-pill[data-agent]").textContent()) === "@Review bot",
  `${JSON.stringify(said)} ${meta}`,
);

/* 9 — not delivered, tried again; the key refused; offline. */
const became = (state) => page.evaluate((s) => void (window.__cloud.webhooks.became = s), state);
const say = async (words) => {
  await box.click();
  await page.keyboard.type(words);
  await page.keyboard.press("Enter");
};
await became({ state: "failed", why: "down" });
await say("@Review bot and this?");
await poll(async () => (await line()).at(-1).startsWith("Not delivered to Review bot."));
await page.screenshot({ path: `${SHOTS}webhooks-13-failed.png` });
await became({ state: "sent" });
await tid("comment-tag-act").last().click();
await poll(async () => (await line()).at(-1).startsWith("Sent to Review bot."));
const twice = await calls("cloud_agent_tag");
step("one that was not delivered is tried again, the same tag", twice.length === 3 && twice[1].comment === twice[2].comment && twice[0].comment !== twice[1].comment, JSON.stringify(twice.slice(1)));
await became({ state: "failed", why: "key" });
await say("@Review bot a third");
await poll(async () => (await line()).at(-1).startsWith("The key for Review bot was refused."));
await tid("comment-tag-act").last().click();
await shows("webhook-head");
step("a refused key leads to the agent's own page", (await text("cloud-page-title")).startsWith("Review bot"));
await tid("webhook-update-key").click();
await tid("webhook-key").fill("rt-newest");
await tid("webhook-save").click();
await gone("webhook-save");
await closeCloud();
const resent = await poll(async () => ((await line()).at(-1).startsWith("Sending to Review bot") ? line() : null));
await poll(async () => (await line()).at(-1).startsWith("Sent to Review bot."), 15000);
step("a new key given there, the comment no longer says it was refused: the tag is on its way, then sent", resent.length === 3, JSON.stringify(resent));
await say("no tag at all");
step("a comment with no tag calls nobody", (await calls("cloud_agent_tag")).length === 4);

/* 10 — the agent answers. */
await page.evaluate((note) => {
  const at = note.replace(/\.md$/, ".meta.jsonl");
  const raw = window.__fs.get(at);
  const lines = raw.trim().split("\n").map((l) => JSON.parse(l));
  const thread = lines.find((l) => l.id === "talk1");
  thread.comments.push({ author: "Review bot", at: Date.now() + 2000, body: "Checked. It is right." });
  window.__fs.set(at, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  window.__emit("file-externally-changed", { path: at, snapshot: {} });
}, NOTE);
const answered = await poll(async () => {
  const entry = page.locator(".comment-entry").last();
  return (await entry.textContent()).includes("Checked. It is right.") ? entry.textContent() : null;
}).catch(() => "");
await page.screenshot({ path: `${SHOTS}webhooks-14-answered.png` });
step(
  "its answer is marked as an agent's, and the lines of what was sent before it are gone",
  answered.includes("Review botAgent") && (await line()).length === 0,
  `${answered} ${JSON.stringify(await line())}`,
);

/* 11 — told that it is paused: the notification leads to its page. */
await patchHook({ paused: "limit", pausedAt: Date.now() });
await page.evaluate((id) => {
  window.__told = [
    { id: "n-1", kind: "webhook", actor: id, by: "Review bot", text: "Review bot is paused: it was called about files 30 times in a day", name: null, path: null, dir: false, section: null, library: false, at: Date.now() - 60_000, read: false },
  ];
}, BOT);
await tid("bell").click();
await poll(async () => (await tid("notification").count()) === 1);
step("an agent's notification has a bot's picture, not a person's letters", (await tid("notification").locator(".avatar.is-agent .bot-mark").count()) === 1);
await page.screenshot({ path: `${SHOTS}webhooks-15-told.png` });
await tid("notification").click();
await shows("webhook-trouble");
step("a notification of a pause opens the page of the agent it is about", (await text("cloud-page-title")).startsWith("Review bot") && (await tid("webhook-fix").count()) === 1);
await patchHook({ paused: null, pausedAt: null });
await closeCloud();
await page.locator('[title="Back to files"]').click();

/* 12 — a note's text offers none. */
await page.locator(`${EDITOR} p`).last().click();
await page.keyboard.press("End");
await page.keyboard.type(" @rev");
await page.waitForTimeout(400);
const inText = await menu();
step("the list in a note's text has no agents", agentsIn(inText).length === 0 && !JSON.stringify(inText).includes("Review bot"), JSON.stringify(inText));
await page.keyboard.press("Escape");

/* 13 — Claude: a login to keep there. */
await openAgents();
await openHook();
await tid("webhook-move").click();
await tid("webhook-service-claude").click();
await tid("webhook-login-make").click();
await shows("webhook-login");
await shot("15-claude");
const login = await tid("webhook-login").inputValue();
await tid("webhook-next").click();
step(
  "a service whose runs start on a new computer is given a login to keep, and asks for a token",
  login.endsWith("@notes.example.com") && (await text("webhook-step-3")).includes("Paste the task’s address and token") && (await tid("webhook-open-page").count()) === 1,
  login.slice(-30),
);
await tid("webhook-back").click();
await shows("webhook-badge");

/* 14 — removed. */
await tid("webhook-remove").click();
await shows("webhook-leave");
await shot("16-remove");
await tid("webhook-leave-yes").click();
await shows("webhook-step-1");
await tid("webhook-back").click();
await poll(async () => (await text("agent-webhook")) === "Set up webhook");
await tid("agent-back").click();
await shows(`agent-${BOT}`);
step("removed, it is as before it was set up", (await tid(`agent-webhook-line-${BOT}`).count()) === 0);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length === 0 ? 0 : 1);
