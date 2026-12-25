// Drives the REAL App's cloud surfaces in Chromium (cloud.html boots <App/>
// over an IPC stub whose cloud_* commands answer from a scripted fake of
// the engine): the not-connected state, the setup wizard's three outcomes
// (a fresh domain, a domain that already holds a workspace, a folder that
// carries that workspace's marker), the Cloud window's Sync page: phases, sync now / pause,
// the held mass-deletion (toast → Sync page → confirm), a conflict copy's toast,
// `cloud-applied` refreshing the tree, presence chips, a document another
// Mac holds opening view-only under its banner and Take over, the worker update
// card and its badge, the version rail reading a revision another Mac
// mirrored and restoring it, Add a
// device, disconnect, the wipe → teardown prompt, the join flow
// opening the downloaded folder, the invite door: one paste filling both
// boxes, a refused code spending nothing, a code or a key for a domain this
// Mac already has never traded (open that copy, or disconnect a stopped one
// first), a download on the member's own
// credential, the People page: the superadmin listed as you, inviting somebody, the
// line shown once, and the three ways access goes away; the Devices page, an
// owner's other list on it; and the Agents page with its three lists: adding
// an agent with publishing off until it is ticked, the prompt to hand over
// shown once, a new login code, changing what it may do and its name,
// logging one machine out, and removing it — and publishing:
// the Live chip's not-connected
// door, publishing a note at a random then a chosen address, the chip's five
// states and the tab's live glyph, the sidebar's live dots, the folder
// dialog, the published list (home page, stop), and the sidebar's undoable
// stop — and the sidebar footer's sync line, the title row's facepile and
// the faces on a row somebody is editing.
import { chromium } from "playwright";

import { existsSync, mkdirSync, readFileSync } from "node:fs";
const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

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
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

// The worker's compatibility date, from its one source — the wizard's
// prompt must carry exactly this (through vite's virtual module).
const versionTs = readFileSync(new URL("../cloud-worker/src/version.ts", import.meta.url), "utf8");
const COMPAT_DATE = versionTs.match(/^export const COMPATIBILITY_DATE = "([^"]+)";$/m)[1];
const WORKER_VERSION = Number(versionTs.match(/^export const WORKER_VERSION = (\d+);$/m)[1]);
/** The key cloud_mint_token answers, and the sign-in cloud_recover trades it for (cloud.html). */
const TOKEN = "ab".repeat(32);
const RECOVERED = "ef".repeat(32);

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => {
  pageErrors.push(e.message);
  console.log("PAGEERROR:", e.message);
});

const PORT = process.env.PORT ?? "1420";
await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html`);
// The fake engine's worker answers with the version this app was built for.
await page.evaluate((v) => {
  window.__cloud.workerVersion = v;
}, WORKER_VERSION);

// The invite the stub is scripted with, plus the line an owner would send.
const INVITE = {
  endpoint: "https://notes.example.com",
  code: "dkln-K7QM2-9XVR4-8TBHN-3WGYD",
  token: "cd".repeat(32),
  member: { memberId: "m-1a2b3c4d", email: "bob@example.com", name: "Bob" },
  error: null,
};
INVITE.blob = `doklin-invite ${INVITE.endpoint} ${INVITE.code}`;

/** A real paste into a field: React's onPaste is what fills both boxes, so
 *  typing the text in would test nothing. */
const paste = (testid, text) =>
  page.evaluate(
    ([id, t]) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      el.focus();
      const data = new DataTransfer();
      data.setData("text", t);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    [testid, text],
  );

const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((x) => x.cmd === c), cmd);
const lastCall = async (cmd) => (await calls(cmd)).at(-1) ?? null;
const emit = (event, payload) => page.evaluate(([e, p]) => window.__emit(e, p), [event, payload]);
const setStatuses = (statuses) => page.evaluate((s) => window.__setStatuses(s), statuses);
const setCloud = (patch) => page.evaluate((p) => Object.assign(window.__cloud, p), patch);
const versionCalls = (cmd) =>
  page.evaluate((c) => window.__versions.calls.filter((x) => x.cmd === c), cmd);
const lastVersionCall = async (cmd) => (await versionCalls(cmd)).at(-1) ?? null;
const dialog = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`);
const tid = (id) => page.locator(`[data-testid="${id}"]`);
/** Everything the superadmin may do: what the domain answers this Mac by default. */
const SUPERADMIN_CAN = ["work", "people.see", "people.invite", "people.recover", "people.remove", "people.roles", "agents.own", "agents.manage", "devices.own", "pages.manage", "usage.see", "workspace.manage"];
const status = (over = {}) => ({
  root: "/docs",
  domain: "notes.example.com",
  endpoint: "https://notes.example.com",
  wsId: "w-new",
  name: "docs",
  phase: "idle",
  lastSyncMs: Date.now(),
  error: null,
  pendingDeletes: 0,
  pendingAdds: 0,
  usage: { mode: "normal", cause: null, today: 0, fleetToday: null, cap: 100000, plan: "free", resumesAt: null, waiting: 0, liftable: false, lifted: false },
  me: "Sherin",
  meId: "m-owner",
  can: SUPERADMIN_CAN,
  superadmin: "Ada",
  workerVersion: WORKER_VERSION,
  versions: { mirrored: 0, cloud: 0, lastMirrorMs: null, horizonDays: null },
  public: [],
  presence: [],
  leases: [],
  notifications: { unread: 0, latest: 0 },
  push: { on: true, signedUp: false },
  spaces: [],
  ...over,
});
const openPanelFromGear = async () => {
  await page.locator(".settings-fab").click();
  await tid("settings-cloud").click();
  await poll(async () => (await dialog("Cloud").count()) === 1);
};

/* 1 — boot: a plain workspace, no dot, the gear's Cloud… item without a badge */
await poll(async () => (await page.locator(".milkdown .ProseMirror").count()) === 1);
await poll(async () => (await page.locator('[data-tree-path="/docs/other.md"]').count()) === 1);
/* 1b — the chip on a note of an unconnected workspace: Publish, and the door to the wizard */
await poll(async () => (await tid("live-chip").count()) === 1);
const pillBefore = await tid("live-chip").textContent();
await tid("live-chip").click();
await poll(async () => (await tid("publish-pop").count()) === 1);
step(
  "chip (not connected): reads Publish, its popover explains and offers Create a workspace",
  pillBefore === "Publish" &&
    (await tid("live-chip").getAttribute("data-state")) === "publish" &&
    (await tid("publish-connect").textContent()).trim() === "Create a workspace" &&
    (await tid("publish-pop").textContent()).includes("connected to a domain"),
  pillBefore,
);
await page.keyboard.press("Escape");
await poll(async () => (await tid("publish-pop").count()) === 0);
await page.locator(".settings-fab").click();
await poll(async () => (await tid("settings-cloud").count()) === 1);
step(
  "boots: /docs listed, no sync line in the footer, Cloud… in the gear menu without a badge",
  (await tid("sync-status").count()) === 0 &&
    (await tid("settings-cloud").locator(".settings-option-dot").count()) === 0 &&
    (await page.locator(".settings-fab-badge").count()) === 0,
);

/* 2 — the Cloud window, not connected: three doors, worded as what they do to a
   workspace — join one, create one, recover one with its Cloudflare account */
await tid("settings-cloud").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
const doorNames = (await page.locator(".cloud-doors button").allTextContents()).map((t) => t.trim());
step(
  "Cloud window (not connected): Join a workspace, Create a workspace (enabled: a folder is open), Recover with your Cloudflare account",
  doorNames.join("|") === "Join a workspace|Create a workspace|Recover with your Cloudflare account" &&
    (await tid("connect-domain").isEnabled()) &&
    (await tid("recover-domain").count()) === 1,
  doorNames.join(" · "),
);
await page.screenshot({ path: SHOTS + "cloud-01-not-connected.png" });

/* 3 — the wizard: name prefilled, the domain typed, the prompt built from it */
await tid("connect-domain").click();
await poll(async () => (await dialog("Create a workspace").count()) === 1);
const nameValue = await tid("name-input").inputValue();
await tid("domain-input").fill("Notes.Example.com");
await settle();
// Whoever connects the account is the superadmin, so they say who they are
// before there is a prompt to run.
const noPromptWithoutYou = (await tid("setup-prompt").count()) === 0;
await tid("person-name-input").fill("Ada");
await tid("person-email-input").fill("ada@example.com");
await poll(async () => (await tid("setup-prompt").count()) === 1);
const setupPrompt = await tid("setup-prompt").textContent();
step(
  "wizard: name prefilled from the folder, no prompt until you say who you are; the prompt carries the key, the derived names, the route and the runtime date",
  nameValue === "docs" &&
    noPromptWithoutYou &&
    setupPrompt.includes(TOKEN) &&
    setupPrompt.includes('name = "doklin-notes-example-com"') &&
    setupPrompt.includes('bucket_name = "doklin-notes-example-com"') &&
    setupPrompt.includes('routes = [{ pattern = "notes.example.com", custom_domain = true }]') &&
    setupPrompt.includes(`compatibility_date = "${COMPAT_DATE}"`) &&
    setupPrompt.includes(`"version" is at least ${WORKER_VERSION}`) &&
    setupPrompt.includes("ENDPOINT: https://notes.example.com"),
  `name=${nameValue}`,
);

/* 4 — a workers.dev name changes the prompt's routing; back to the domain */
await page.locator(".cloud-choice", { hasText: "workers.dev" }).click();
await tid("workers-name-input").fill("doklin-Sherin-Notes");
await poll(async () => (await tid("setup-prompt").textContent()).includes("workers_dev = true"));
const devPrompt = await tid("setup-prompt").textContent();
step(
  "workers.dev choice: the prefix is implied, no route, the endpoint is what wrangler prints",
  devPrompt.includes('name = "doklin-sherin-notes"') &&
    !devPrompt.includes("routes =") &&
    devPrompt.includes("ENDPOINT: <the workers.dev URL wrangler printed>") &&
    (await tid("endpoint-input").inputValue()) === "",
);
await page.locator(".cloud-choice", { hasText: "A domain of my own" }).click();
await poll(async () => (await tid("endpoint-input").inputValue()) === "https://notes.example.com");

/* 5 — probe: an unreachable domain shows the engine's words, as a sentence */
await setCloud({ probe: "couldn't reach notes.example.com: connection refused" });
await tid("probe-button").click();
await poll(async () => (await tid("setup-error").count()) === 1);
step(
  "probe failure shows the engine's message, as a sentence",
  (await tid("setup-error").textContent()) === "Couldn't reach notes.example.com: connection refused.",
);

/* 6 — probe: a fresh domain → Connect & upload */
await setCloud({
  probe: { workerVersion: WORKER_VERSION, bundledVersion: WORKER_VERSION, workspace: null },
});
await tid("probe-button").click();
await poll(async () => (await tid("probe-outcome").count()) === 1);
step(
  "fresh domain: 'holds nothing yet', Connect & upload offered, no Download / Resume",
  (await tid("probe-outcome").textContent()).includes("holds nothing yet") &&
    (await tid("connect-upload").count()) === 1 &&
    (await tid("download-here").count()) === 0 &&
    (await tid("resume-folder").count()) === 0 &&
    (await lastCall("cloud_probe")).args.endpoint === "https://notes.example.com" &&
    (await lastCall("cloud_probe")).args.token === TOKEN,
);
await page.screenshot({ path: SHOTS + "cloud-02-wizard-fresh.png" });

/* 7 — connect & upload: progress, then the done card; the engine got root + endpoint + token + name */
const connectNote = await dialog("Create a workspace").locator(".cloud-step-note").first().textContent();
await tid("connect-upload").click();
const sawProgress = await poll(
  async () => {
    const t = await page.locator(".cloud-progress-text").textContent().catch(() => "");
    return t && t.includes("Uploading") && t.includes("of 3") ? t : null;
  },
  4000,
  20,
).catch(() => null);
await poll(async () => (await tid("setup-done").count()) === 1);
const connectCall = await lastCall("cloud_connect");
const tradedFirst = await lastCall("cloud_recover");
step(
  "Connect & upload: the key is traded first, as the person named, for this Mac's own sign-in; then progress, the done card, and cloud_connect(root, endpoint, that sign-in, name)",
  !!sawProgress &&
    tradedFirst.args.endpoint === "https://notes.example.com" &&
    tradedFirst.args.key === TOKEN &&
    tradedFirst.args.email === "ada@example.com" &&
    tradedFirst.args.name === "Ada" &&
    connectCall.args.root === "/docs" &&
    connectCall.args.endpoint === "https://notes.example.com" &&
    connectCall.args.token === RECOVERED &&
    connectCall.args.name === "docs",
  sawProgress ?? "no progress text seen",
);
await page.locator(".modal-btn", { hasText: "Done" }).click();
await poll(async () => (await dialog("Create a workspace").count()) === 0);

/* 7b — the connect moved the folder's files into Library (the engine's
   move, as the wizard said it would): the open note follows them there, and
   so does what is stored about the folder. The tree is three lists, the
   shared files under Library. */
await poll(async () => (await page.locator('[data-testid="section-library"] [data-tree-path="/docs/Library/notes.md"]').count()) === 1);
const afterMove = await page.evaluate(() => ({
  tabs: JSON.parse(localStorage.getItem("doklin:session")).sessions["/docs"].tabs.map((t) => t.path),
  oldGone: !window.__fs.has("/docs/notes.md"),
}));
const writesAtMove = await page.evaluate(() => window.__writes.length);
step(
  "connect: the wizard says the files move into Library; after it the open note, the stored tabs and the tree are there",
  connectNote.includes("moves this folder’s files into a Library folder inside it") &&
    connectNote.includes("leaves hidden ones where they are") &&
    afterMove.tabs.join() === "/docs/Library/notes.md" &&
    afterMove.oldGone &&
    (await page.locator('[data-tree-path="/docs/notes.md"]').count()) === 0 &&
    (await page.locator(".tab.is-active .tab-label").textContent()) === "notes" &&
    (await page.locator(".ProseMirror h1").first().textContent())?.includes("Notes"),
  JSON.stringify(afterMove),
);

/* 8 — the footer says Synced, in green, and its tooltip names the domain */
await poll(async () => (await tid("sync-status").count()) === 1);
step(
  "footer: the sync line reads Synced (green), its tooltip names the domain",
  (await tid("sync-status").getAttribute("data-phase")) === "idle" &&
    (await tid("sync-status").textContent()) === "Synced" &&
    (await tid("sync-status").getAttribute("class")).includes("is-live") &&
    (await tid("sync-status").getAttribute("title")).includes("notes.example.com"),
);

/* 9 — the Cloud window, connected: the Sync page's phase line, sync now, pause / resume */
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
const phaseText = await tid("phase-text").textContent();
await tid("sync-now").click();
await poll(async () => (await calls("cloud_sync_now")).length === 1);
await tid("pause-toggle").click();
await poll(async () => (await tid("phase-text").textContent()) === "Paused");
const pausedOk =
  (await tid("pause-toggle").textContent()) === "Resume" && (await tid("sync-now").isDisabled());
await tid("pause-toggle").click();
await poll(async () => (await tid("phase-text").textContent()).startsWith("Synced"));
step(
  "Cloud window (connected): the Sync page says 'Synced just now', Sync now calls the engine, Pause → 'Paused' + Resume, Resume → synced",
  phaseText === "Synced just now" &&
    pausedOk &&
    (await tid("presence-empty").count()) === 1 &&
    (await page.locator(".cloud-head-domain").textContent()) === "notes.example.com",
  phaseText,
);
await page.screenshot({ path: SHOTS + "cloud-03-panel-connected.png" });
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 9a — publish the open note at a random address */
await tid("live-chip").click();
await poll(async () => (await tid("publish-go").count()) === 1);
await tid("publish-go").click();
await poll(async () => (await calls("cloud_publish")).length === 1);
await poll(async () => (await tid("live-chip").getAttribute("data-state")) === "live");
const firstPublish = await lastCall("cloud_publish");
const publishedUrl = await tid("publish-url").textContent();
step(
  "chip: Publish sends the note's path with no slug; the chip reads Live, the link is a random address, the sidebar row gets a dot",
  firstPublish.args.path === "/docs/Library/notes.md" &&
    firstPublish.args.slug === null &&
    /^notes\.example\.com\/[a-z0-9]{8}$/.test(publishedUrl) &&
    (await tid("publish-by").textContent()).includes("by you") &&
    (await page.locator('[data-tree-path="/docs/Library/notes.md"] [data-testid="tree-published"]').count()) === 1,
  publishedUrl,
);
await page.screenshot({ path: SHOTS + "cloud-09-published.png" });

/* 9b — a chosen address, and Copy */
await tid("publish-change").click();
await tid("publish-slug").fill("team-notes");
await tid("publish-rename").click();
await poll(async () => (await lastCall("cloud_publish")).args.slug === "team-notes");
await poll(async () => (await tid("publish-url").textContent()) === "notes.example.com/team-notes");
await tid("publish-copy").click();
await poll(async () => (await page.evaluate(() => navigator.clipboard.readText())) === "https://notes.example.com/team-notes");

// Attribution is by person: the same page, published by
// somebody else, names them — and one published from another Mac of your own
// reads as yours, because `me` is a person rather than a Mac.
await page.evaluate(() => {
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, public: s.public.map((p) => ({ ...p, by: "Bob" })) }]);
});
await poll(async () => (await tid("publish-by").textContent()).includes("Published by Bob"));
const byOther = await tid("publish-by").textContent();
await page.evaluate(() => {
  const s = window.__cloud.statuses[0];
  window.__setStatuses([{ ...s, public: s.public.map((p) => ({ ...p, by: window.__cloud.me })) }]);
});
await poll(async () => (await tid("publish-by").textContent()).includes("by you"));

// A rename that landed folds the address away; Change address opens it again.
const foldedAfterRename = (await tid("publish-slug").count()) === 0;
await tid("publish-change").click();
await tid("publish-slug").fill("AB");
await poll(async () => (await tid("publish-pop").locator(".modal-error").count()) === 1);
step(
  "chip: Change address re-publishes under the chosen slug and folds away, Copy puts the link on the clipboard, a bad slug is refused before the engine sees it; a page names the person who published it",
  (await tid("publish-rename").isDisabled()) &&
    foldedAfterRename &&
    (await calls("cloud_publish")).length === 2 &&
    byOther.includes("Published by Bob") &&
    !byOther.includes("by you"),
);
await page.keyboard.press("Escape");
await poll(async () => (await tid("publish-pop").count()) === 0);

/* 9b2 — the chip's states, in words: Live with its address (and the tab's
   glyph), Not updating while sync is stopped short of the page, Page offline
   when the domain doesn't take this Mac's sign-in, and Updating while an
   edit made here is on its way — which lasts past the save, until a sync
   completes after it */
const currentStatus = () => page.evaluate(() => window.__cloud.statuses[0]);
const patchStatus = async (over) => setStatuses([{ ...(await currentStatus()), ...over }]);
const chipState = () => tid("live-chip").getAttribute("data-state");
const chipText = () => tid("live-chip").textContent();
const reasonOf = async () => {
  await tid("live-chip").click();
  await poll(async () => (await tid("publish-pop").count()) === 1);
  const reason = (await tid("publish-state").count()) === 1 ? await tid("publish-state").textContent() : "";
  const heading = await tid("publish-pop").locator(".live-pop-head").textContent();
  await page.keyboard.press("Escape");
  await poll(async () => (await tid("publish-pop").count()) === 0);
  return { reason, heading };
};
const liveText = await chipText();
const liveTitle = await tid("live-chip").getAttribute("title");
const liveHead = await reasonOf();
const tabGlyph = await page.locator('.tab.is-active [data-testid="tab-live"]').count();
await patchStatus({ phase: "paused" });
await poll(async () => (await chipState()) === "stale");
const staleText = await chipText();
const stale = await reasonOf();
await patchStatus({ phase: "revoked" });
await poll(async () => (await chipState()) === "offline");
const revokedText = await chipText();
const revoked = await reasonOf();
await patchStatus({ phase: "idle" });
await poll(async () => (await chipState()) === "live");
await page.locator(".milkdown .ProseMirror").first().click();
await page.keyboard.press("ControlOrMeta+End");
await page.keyboard.type(" Edited here.");
await poll(async () => (await chipState()) === "updating");
const updatingText = await chipText();
await poll(async () => (await page.locator(".tab.is-active .tab-close.is-dirty").count()) === 0);
const updating = await reasonOf();
const updatingAfterSave = (await chipState()) === "updating";
await patchStatus({ lastSyncMs: Date.now() });
await poll(async () => (await chipState()) === "live");
step(
  "chip states: Live /team-notes (the address its tooltip, the tab's glyph); paused → Not updating and why; revoked → Page offline, and why; an edit → Updating, past the save, until a sync completes after it",
  liveText === "Live/team-notes" &&
    liveTitle === "https://notes.example.com/team-notes" &&
    liveHead.heading.includes("“notes” is live") &&
    liveHead.reason === "" &&
    tabGlyph === 1 &&
    staleText === "Not updating" &&
    stale.reason.includes("paused") &&
    stale.heading.includes("isn’t updating") &&
    revokedText === "Page offline" &&
    revoked.reason.includes("doesn't accept this Mac's token") &&
    updatingText === "Updating" &&
    updating.reason === "Your latest changes appear once synced." &&
    updatingAfterSave &&
    // The edit was saved where the note is now, and nothing at the top.
    (await page.evaluate((from) => {
      const since = window.__writes.slice(from);
      return since.includes("/docs/Library/notes.md") && !since.includes("/docs/notes.md");
    }, writesAtMove)),
  `${liveText} · ${staleText} · ${revokedText} · ${updatingText}`,
);
await page.screenshot({ path: SHOTS + "cloud-09b-chip.png" });

/* 9c — a folder has no page: its menu offers none, and a note in it is
   published on its own */
await page.locator('[data-tree-path="/docs/Library/Projects"]').click({ button: "right" });
await poll(async () => (await page.locator(".sidebar-menu-item").count()) > 0);
const folderMenu = await page.locator(".sidebar-menu-item").allTextContents();
await page.keyboard.press("Escape");
await page.locator('[data-tree-path="/docs/Library/Projects"]').click(); // folders start closed
await page.locator('[data-tree-path="/docs/Library/Projects/plan.md"]').click();
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Plan"));
await poll(async () => (await tid("live-chip").getAttribute("data-state")) === "publish");
await tid("live-chip").click();
await poll(async () => (await tid("publish-go").count()) === 1);
await tid("publish-go").click();
await poll(async () => (await tid("live-chip").getAttribute("data-state")) === "live");
const planCall = await lastCall("cloud_publish");
const planSlug = (await tid("publish-url").textContent()).split("/").pop();
await page.keyboard.press("Escape");
await poll(async () => (await tid("publish-pop").count()) === 0);
await poll(async () => (await page.locator('[data-tree-path="/docs/Library/Projects/plan.md"] [data-testid="tree-published"]').count()) === 1);
step(
  "a folder has no page: its menu offers no Publish, and the note inside it is published on its own; the folder's row gets no dot",
  folderMenu.length > 0 &&
    !folderMenu.some((t) => /publish/i.test(t)) &&
    planCall.args.path === "/docs/Library/Projects/plan.md" &&
    /^[a-z0-9]{8}$/.test(planSlug) &&
    (await page.locator('[data-tree-path="/docs/Library/Projects"] [data-testid="tree-published"]').count()) === 0,
  folderMenu.join(" · "),
);
await page.screenshot({ path: SHOTS + "cloud-10-note-in-folder-published.png" });

/* 9d — the published list: one row per note, by path, home page, stop */
await tid("sync-status").click();
await poll(async () => (await tid("cloud-page-pages").count()) === 1);
const doorText = `${await tid("cloud-page-pages").locator(".cloud-rail-text").textContent()} (${await tid("cloud-page-pages").locator(".cloud-rail-count").textContent()})`;
await tid("cloud-page-pages").click();
await poll(async () => (await tid("cloud-page-title").textContent()) === "Published pages");
await poll(async () => (await tid("published-row").count()) === 2);
const rowSlugs = await page.locator('[data-testid="published-row"]').evaluateAll((els) => els.map((e) => e.dataset.slug));
const notesRow = page.locator('[data-testid="published-row"][data-slug="team-notes"]');
await notesRow.locator('[data-testid="published-home"]').click();
await poll(async () => (await lastCall("cloud_set_root")).args.slug === "team-notes");
await poll(async () => (await notesRow.locator(".published-badge", { hasText: "Home page" }).count()) === 1);
step(
  "published list: the window's rail counts 2, a row for each note in the order of its path, Use as home page sets the root",
  doorText === "Published pages (2)" && rowSlugs.join(",") === `${planSlug},team-notes`,
  `${doorText} · ${rowSlugs.join(",")}`,
);
await page.screenshot({ path: SHOTS + "cloud-11-published-list.png" });
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 9e — deleting a folder stops the pages in it, says so, and its Undo
   brings them back at the same addresses */
const trashedBefore = await page.evaluate(() => window.__trashed.length);
await page.locator('[data-tree-path="/docs/Library/Projects"]').click({ button: "right" });
await poll(async () => (await page.locator(".sidebar-menu-item", { hasText: "Delete" }).count()) === 1);
await page.locator(".sidebar-menu-item", { hasText: "Delete" }).click();
await poll(async () => (await page.locator(".toast", { hasText: "Deleted “Projects”" }).count()) === 1);
const deleteToast = await page.locator(".toast", { hasText: "Deleted “Projects”" }).textContent();
const trashed = await page.evaluate((from) => window.__trashed.slice(from), trashedBefore);
await poll(async () => !(await currentStatus()).public.some((p) => p.slug === planSlug));
const publishesBefore = (await calls("cloud_publish")).length;
await page.locator(".toast", { hasText: "Deleted “Projects”" }).locator(".toast-btn", { hasText: "Undo" }).click();
await poll(async () => (await calls("cloud_publish")).length === publishesBefore + 1);
const republished = await lastCall("cloud_publish");
await poll(async () => (await currentStatus()).public.some((p) => p.slug === planSlug));
step(
  "delete: a folder with a page in it goes to the Trash and the toast names the page that stopped; Undo puts it back and publishes the note again at the same address",
  trashed.includes("/docs/Library/Projects") &&
    deleteToast.includes(`Its public page at notes.example.com/${planSlug} stopped with it.`) &&
    republished.args.path === "/docs/Library/Projects/plan.md" &&
    republished.args.slug === planSlug &&
    (await page.evaluate(() => window.__untrashed.includes("/docs/Library/Projects"))),
  deleteToast,
);
await page.screenshot({ path: SHOTS + "cloud-11b-delete-toast.png" });

/* 9f — the sidebar's Stop publishing is immediate and undoable */
await page.locator('[data-tree-path="/docs/Library/notes.md"]').click({ button: "right" });
await poll(async () => (await page.locator(".sidebar-menu-item", { hasText: "Stop publishing" }).count()) === 1);
await page.locator(".sidebar-menu-item", { hasText: "Stop publishing" }).click();
await poll(async () => (await lastCall("cloud_unpublish")).args.slug === "team-notes");
await poll(async () => (await page.locator(".toast").count()) === 1);
const stopToast = await page.locator(".toast").textContent();
await page.locator(".toast-btn", { hasText: "Undo" }).click();
await poll(async () => (await lastCall("cloud_publish")).args.slug === "team-notes");
await poll(async () => (await page.locator('[data-tree-path="/docs/Library/notes.md"] [data-testid="tree-published"]').count()) === 1);
step(
  "sidebar: Stop publishing stops at once and the toast's Undo brings the page back under the same slug",
  stopToast.includes("Stopped publishing notes.md"),
  stopToast,
);
await page.locator('[data-tree-path="/docs/Library/notes.md"]').click();
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Notes"));
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);

/* 10 — every phase reaches the Sync page's line and dot (and the rail's), and the footer's words.
   A sync pass shows as Syncing… only once it has run a moment: the engine
   passes through "syncing" every 15 s, and most passes end in a blink. */
const phases = [
  ["offline", "Offline", "Offline"],
  ["syncing", "Syncing", "Syncing…"],
  ["revoked", "token isn't accepted", "Not signed in"],
  ["error", "disk full", "Can't sync"],
  ["pending-deletes", "deletions waiting", "3 deletions to confirm"],
  // Last: step 11 reads the worker-outdated status this leaves.
  ["worker-outdated", "Waiting on a worker update", "Worker update needed"],
];
// A pass that ends within the moment never says Syncing…
await setStatuses([status()]);
await poll(async () => (await tid("sync-status").getAttribute("data-phase")) === "idle");
await setStatuses([status({ phase: "syncing" })]);
await settle(300);
await setStatuses([status()]);
await settle(900);
const blinkStayedSynced = (await tid("sync-status").textContent()) === "Synced";
let phasesOk = true;
const footerWords = [];
for (const [phase, words, footer] of phases) {
  await setStatuses([
    status({ phase, error: phase === "error" ? "disk full" : null, pendingDeletes: phase === "pending-deletes" ? 3 : 0 }),
  ]);
  await poll(async () => (await tid("phase-text").textContent()).toLowerCase().includes(words.toLowerCase()));
  phasesOk &&= (await tid("phase-row").locator(`.cloud-dot.phase-${phase}`).count()) === 1;
  phasesOk &&= (await tid("cloud-page-sync").locator(`.cloud-dot.phase-${phase}`).count()) === 1;
  phasesOk &&= await poll(async () => (await tid("sync-status").getAttribute("data-phase")) === phase).catch(() => false);
  footerWords.push(await tid("sync-status").textContent());
  phasesOk &&= footerWords.at(-1) === footer;
}
step(
  "phases: each reaches the Sync page's line and dot, and the rail's dot, and the footer says it in words; a pass that ends in a blink never says Syncing…",
  phasesOk && blinkStayedSynced,
  footerWords.join(" / "),
);

/* 11 — worker behind: the card on the Sync page, the rail's pill, the badge on the gear and its menu item */
const behindCard = (await tid("worker-behind").count()) === 1;
const railPill = ((await tid("cloud-page-worker").locator(".cloud-rail-pill").textContent()) ?? "").trim();
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
const gearBadge = (await page.locator(".settings-fab-badge").count()) === 1;
await page.locator(".settings-fab").click();
await poll(async () => (await tid("settings-cloud").count()) === 1);
const menuDot = (await tid("settings-cloud").locator(".settings-option-dot").count()) === 1;
await page.keyboard.press("Escape");
step("worker behind: the Sync page's card, Update on the rail's Worker, the gear badge, the menu item's dot", behindCard && railPill === "Update" && gearBadge && menuDot, railPill);

/* 11b — the version store's line, first on Version history: how much of
   this Mac's history the domain holds, and what it says while the domain
   holds none */
await setStatuses([status({ versions: { mirrored: 12, cloud: 30, lastMirrorMs: Date.now() - 5 * 60000, horizonDays: null } })]);
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
await tid("cloud-page-history").click();
await poll(async () => (await tid("versions-line").count()) === 1);
const mirrorLine = await tid("versions-line").textContent();
await setStatuses([status({ versions: { mirrored: 0, cloud: 0, lastMirrorMs: null, horizonDays: null } })]);
await poll(async () => (await tid("versions-line").textContent()).includes("Nothing on"));
const emptyLine = await tid("versions-line").textContent();
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
step(
  "version history: the page says what the domain holds, and when it holds none, that this Mac's history goes up",
  mirrorLine.includes("30 snapshots on notes.example.com") &&
    mirrorLine.includes("12 from this Mac") &&
    emptyLine.includes("Nothing on notes.example.com yet"),
  `${mirrorLine} / ${emptyLine}`,
);

/* 12 — the Worker page, where the window opens while the worker is behind:
   connecting Cloudflare once, then the update walked step by step, and an
   update that didn't go through */
await setStatuses([status({ phase: "worker-outdated", workerVersion: 0 })]);
await page.evaluate((latest) => {
  window.__cloud.workerVersion = 0;
  Object.assign(window.__cloud.worker, { connected: false, latest, update: null, connectError: "Cloudflare didn't accept this token.", updateError: null });
}, { worker: WORKER_VERSION, tag: "v0.1.300" });
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
const opensOnWorker = (await tid("cloud-page-worker").getAttribute("aria-current")) === "page";
const workerPage = page.locator('[data-page="worker"]');
await poll(async () => (await tid("worker-token-steps").count()) === 1);
const versionLine = await page.locator(".cloud-version-line").textContent();
const scopeNote = await tid("worker-token-scope").textContent();
const CF_PASTE = "cf_harness-token-0123456789abcdef";
await tid("worker-token").fill(CF_PASTE);
await page.screenshot({ path: SHOTS + "cloud-04-connect-card.png" });
await tid("worker-connect").click();
await poll(async () => (await workerPage.textContent()).includes("Cloudflare didn't accept this token."));
const refusedConnect = (await calls("cloud_worker_connect")).length === 1 && (await tid("worker-update").count()) === 0;
await page.evaluate(() => {
  window.__cloud.worker.connectError = null;
});
await tid("worker-connect").click();
await poll(async () => (await tid("worker-update").count()) === 1);
const workerConnectCall = await lastCall("cloud_worker_connect");
await page.screenshot({ path: SHOTS + "cloud-04-update-card.png" });

// An update the new worker didn't answer for: said, and offered again.
const DIDNT = "The new worker (v62) didn't answer as it should — v61 answered in its place. The domain keeps v61; try the update again later.";
await page.evaluate((why) => {
  window.__cloud.worker.updateError = why;
}, DIDNT);
await tid("worker-update").click();
await poll(async () => (await tid("worker-progress").count()) === 1);
const sawWorkerProgress = (await tid("worker-progress").textContent()).length > 0;
await poll(async () => (await workerPage.textContent()).includes(DIDNT));
const offeredAgain = (await tid("worker-update").count()) === 1;

await page.evaluate(() => {
  window.__cloud.worker.updateError = null;
});
await tid("worker-update").click();
await poll(async () => (await tid("worker-updated").count()) === 1, 8000);
const updatedLine = await tid("worker-updated").textContent();
step(
  "Worker page: the window opens on it; v0 → current; connect Cloudflare once with the pasted token made for the worker the page names (a refusal said in its own words), then Update walks the steps — one the new worker didn't answer for says why and is offered again, the next switches and the badge goes",
  opensOnWorker &&
    versionLine.includes("v0") &&
    versionLine.includes(`v${WORKER_VERSION}`) &&
    scopeNote.includes("to the one worker doklin-notes-example-com") &&
    scopeNote.includes("tick Editor on the Workers row") &&
    scopeNote.includes("Read on Account Analytics") &&
    refusedConnect &&
    workerConnectCall?.args.paste === CF_PASTE &&
    workerConnectCall?.args.root === "/docs" &&
    sawWorkerProgress &&
    offeredAgain &&
    (await calls("cloud_worker_update")).length === 2 &&
    updatedLine.includes(`runs v${WORKER_VERSION} now`) &&
    (await page.locator(".settings-fab-badge").count()) === 0,
  `${versionLine} / ${scopeNote} / ${updatedLine}`,
);
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
await page.evaluate((v) => {
  window.__cloud.workerVersion = v;
}, WORKER_VERSION);

/* 12a — a worker behind this app: the Worker page offers the update the
   latest release brings; a latest release the worker couldn't read off
   GitHub is said as that, never as no release having the update yet; and
   only a latest release no newer than the worker is this app being newer
   than any */
const statusesBefore = await page.evaluate(() => window.__cloud.statuses);
const workerBefore = await page.evaluate(() => ({ ...window.__cloud.worker }));
const cardBehind = async (latest) => {
  await setStatuses([status({ workerVersion: WORKER_VERSION - 1 })]);
  await page.evaluate(
    ({ version, latest }) => {
      window.__cloud.workerVersion = version;
      Object.assign(window.__cloud.worker, { connected: true, latest, update: null });
    },
    { version: WORKER_VERSION - 1, latest },
  );
  await tid("sync-status").click();
  await poll(async () => (await dialog("Cloud").count()) === 1);
  await poll(async () => (await tid("worker-card").count()) === 1);
  await poll(async () => !(await workerPage.textContent()).includes("Asking the worker…"));
  const seen = {
    opened: (await tid("cloud-page-worker").getAttribute("aria-current")) === "page",
    text: await workerPage.textContent(),
    offered: await tid("worker-update").count(),
  };
  await page.keyboard.press("Escape");
  await poll(async () => (await dialog("Cloud").count()) === 0);
  return seen;
};
const released = await cardBehind({ worker: WORKER_VERSION, tag: "v0.1.300" });
const unread = await cardBehind(null);
const unreleased = await cardBehind({ worker: WORKER_VERSION - 1, tag: "v0.1.299" });
await setStatuses(statusesBefore);
await page.evaluate(
  ({ version, worker }) => {
    window.__cloud.workerVersion = version;
    Object.assign(window.__cloud.worker, worker);
  },
  { version: WORKER_VERSION, worker: workerBefore },
);
step(
  "Worker page, the worker behind this app: the window opens on it; the latest release's update offered; GitHub unread said as that, not as no release having it; only a release no newer than the worker is this app being newer than any",
  released.opened &&
    unread.opened &&
    unreleased.opened &&
    released.offered === 1 &&
    released.text.includes(`Update to v${WORKER_VERSION}`) &&
    unread.offered === 0 &&
    unread.text.includes("couldn’t be read from GitHub just now") &&
    !unread.text.includes("newer than any release") &&
    unreleased.offered === 0 &&
    unreleased.text.includes("this app is newer than any release"),
  `${released.text} / ${unread.text} / ${unreleased.text}`,
);

/* 12b — Cloudflare usage: the window's page, the account's month in charts
   with the database first, the numbers by day, and a refusal said as the
   worker said it */
const DAY_MS = 86_400_000;
const usageAnswer = (plan = "free") => {
  const now = Date.now();
  const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
  const days = Array.from({ length: 31 }, (_, k) => {
    const i = 30 - k;
    const busy = i === 1;
    const written = busy ? 61950 : 1200 + ((k * 37) % 9) * 420;
    const read = busy ? 360290 : 26000 + ((k * 53) % 11) * 9000;
    const requests = busy ? 6900 : 1800 + ((k * 29) % 7) * 310;
    return {
      day: ymd(now - i * DAY_MS),
      requests: { domain: requests, account: requests + 1200 + ((k * 17) % 5) * 300 },
      cutOff: busy ? 60 : 0,
      cpuMedian: 2 + ((k * 13) % 6) / 4,
      cpuSlowest: busy ? 76 : 18 + ((k * 7) % 9) * 2.5,
      rowsRead: { domain: read, account: read },
      rowsWritten: { domain: written, account: written },
    };
  });
  const paid = plan === "paid";
  return {
    plan,
    at: now,
    days,
    database: { domain: 7467008, account: 7487488 },
    bucket: { domain: 86217994, account: 86218994 },
    objects: 2708,
    month: `${ymd(now).slice(0, 7)}-01`,
    classA: { domain: 11264, account: 11264 },
    classB: { domain: 57730, account: 57735 },
    allowances: {
      requests: paid ? { amount: 10_000_000, per: "month" } : { amount: 100_000, per: "day" },
      rowsRead: paid ? { amount: 25_000_000_000, per: "month" } : { amount: 5_000_000, per: "day" },
      rowsWritten: paid ? { amount: 50_000_000, per: "month" } : { amount: 100_000, per: "day" },
      database: paid ? 10e9 : 500e6,
      databases: 5e9,
      bucket: 10e9,
      classA: 1_000_000,
      classB: 10_000_000,
      cpuMs: paid ? null : 10,
    },
  };
};
await setStatuses([status()]);
await page.evaluate((answer) => {
  window.__cloud.usage_ = { answer, error: null };
}, usageAnswer());
await tid("sync-status").click();
await poll(async () => (await tid("cloud-page-usage").count()) === 1);
await tid("cloud-page-usage").click();
const usagePage = page.locator('[data-page="usage"]');
await poll(async () => (await page.locator(".usage-chart").count()) === 4);
const usageText = await usagePage.textContent();
const sections = await page.locator(".usage-section .cloud-section-label").allTextContents();
const usageCall = await lastCall("cloud_usage");
await settle(500);
await page.screenshot({ path: SHOTS + "cloud-04b-usage.png" });
const firstChart = page.locator(".usage-chart svg").first();
const chartBox = await firstChart.boundingBox();
await firstChart.hover({ position: { x: chartBox.width - 14, y: chartBox.height / 2 } });
await poll(async () => (await page.locator(".usage-tip").count()) === 1);
const tip = await page.locator(".usage-tip").textContent();
const buttons = await usagePage.locator("button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") ?? b.textContent));
const asked = (await calls("cloud_usage")).length;
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
const REFUSAL = "Cloudflare won’t show its analytics to the worker’s token. On Cloudflare, under Manage Account → Account API Tokens, edit the token you connected and add Account Analytics with Read.";
await page.evaluate((error) => {
  window.__cloud.usage_.error = error;
}, REFUSAL);
await tid("sync-status").click();
await poll(async () => (await tid("cloud-page-usage").count()) === 1);
await tid("cloud-page-usage").click();
await poll(async () => (await tid("usage-error").count()) === 1);
const refusal = await tid("usage-error").textContent();
const askedAgain = (await calls("cloud_usage")).length;
step(
  "usage: the Cloud window's Cloudflare usage — the plan, the month in charts and nothing else to switch: the database first, rows written against 100,000 a day with the busiest day, Cloudflare's cut-offs, CPU against 10 ms, R2 against the free month — asked again by the next look, and a refusal in the worker's words",
  usageCall?.args.root === "/docs" &&
    sections.join("|") === "Database (D1)|Worker|Files (R2)" &&
    usageText.includes("busiest 62K on") &&
    usageText.includes("62% of the day’s 100,000") &&
    usageText.includes("100,000 a day") &&
    usageText.includes("Cloudflare cut off 60 of the worker’s requests in these 31 days") &&
    usageText.includes("10 ms") &&
    usageText.includes("86 MB of 10 GB free") &&
    usageText.includes("11.3K of 1 million free") &&
    !usageText.includes("This domain’s part") &&
    tip.includes("Today, so far") &&
    tip.includes("of 100,000 a day") &&
    buttons.join("|") === "Free|Workers Paid|Drive storage" &&
    askedAgain > asked &&
    refusal === REFUSAL,
  `${sections.join("|")} / ${tip} / ${buttons.join("|")} / ${asked} → ${askedAgain} / ${usageText}`,
);
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 13 — pending deletes: toast → Review… → the Sync page lists the paths → confirm */
await setStatuses([status({ phase: "pending-deletes", pendingDeletes: 6 })]);
await emit("cloud-pending-deletes", {
  root: "/docs",
  count: 6,
  total: 12,
  paths: ["a.md", "b.md", "c.md", "d.md", "e.md", "f.md"],
});
await poll(async () => (await page.locator(".toast").count()) === 1);
const deletesToast = await page.locator(".toast").textContent();
const deletesTone = await page.locator(".toast").getAttribute("class");
await page.locator(".toast-btn", { hasText: "Review" }).click();
await poll(async () => (await tid("pending-deletes").count()) === 1);
const listed = await tid("pending-deletes").locator(".cloud-paths li").count();
await tid("confirm-deletes").click();
await poll(async () => (await calls("cloud_confirm_deletes")).length === 1);
await poll(async () => (await tid("pending-deletes").count()) === 0);
step(
  "pending deletes: the toast, Review… opens the Sync page's list of paths, confirming releases them",
  deletesToast.includes("6 files disappeared") &&
    listed === 6 &&
    (await tid("phase-text").textContent()).startsWith("Synced") &&
    deletesTone.includes("is-warn") &&
    (await page.locator(".toast").count()) === 0,
);
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 14 — a conflict copy: the toast's Open the copy opens it */
await page.evaluate(() => {
  window.__fs.set("/docs/Library/notes (conflict — Bob, Jul 11 14.32).md", "# Conflict copy\n\nBob's side.\n");
});
await emit("cloud-conflict", {
  root: "/docs",
  path: "Library/notes.md",
  by: "Bob",
  conflictPath: "Library/notes (conflict — Bob, Jul 11 14.32).md",
});
await poll(async () => (await page.locator(".toast").count()) === 1);
const conflictToast = await page.locator(".toast").textContent();
await page.locator(".toast-btn", { hasText: "Open the copy" }).click();
await poll(async () =>
  (await page.locator(".ProseMirror h1").first().textContent())?.includes("Conflict copy"),
);
/* 14b — an address another section holds: said once, in words */
await emit("cloud-address-taken", { root: "/docs", slug: "roadmap", path: "My files/plan.md" });
await poll(async () => (await page.locator(".toast").count()) === 1);
const takenToast = await page.locator(".toast").textContent();
await page.locator(".toast-close").click();
await poll(async () => (await page.locator(".toast").count()) === 0).catch(() => {});
step(
  "address taken: the toast names the address and the note that was not published",
  takenToast.includes('"roadmap"') && takenToast.includes("plan.md") && takenToast.includes("not published"),
);

step(
  "conflict: the toast names who and what, Open the copy opens the conflict file",
  conflictToast.includes("Bob") && conflictToast.includes("notes.md") && (await page.locator(".toast").count()) === 0,
);

/* 15 — cloud-applied refreshes the tree */
await page.evaluate(() => window.__treeFiles.push("fresh.md"));
await emit("cloud-applied", { root: "/docs", paths: ["Library/fresh.md"] });
await poll(async () => (await page.locator('[data-tree-path="/docs/Library/fresh.md"]').count()) === 1);
step("cloud-applied: the tree picks up the file sync wrote", true);

/* 16 — presence: a chip on the row being edited, and the Sync page's list. The
   engine names people (worker v7): Bob is a person on his Mac, and your own
   other Mac is named as a Mac, since "you are editing" would say nothing. */
await setStatuses([
  status({
    presence: [
      { deviceId: "d-bob", memberId: "m-0000b0b0", name: "Bob Mbeki", device: "Bob's Air", path: "Library/other.md", ts: Date.now() },
      { deviceId: "d-studio", memberId: "m-00000001", name: "Studio", device: "Studio", path: null, ts: Date.now() },
    ],
  }),
]);
await poll(async () => (await tid("tree-presence").count()) === 1);
const chipRow = await tid("tree-presence").locator("xpath=ancestor::button").getAttribute("data-tree-path");
await tid("sync-status").click();
await poll(async () => (await tid("presence-list").count()) === 1);
const hereNow = await tid("presence-list").textContent();
step(
  "presence: Bob Mbeki's face on other.md's row; the Sync page names the person, his Mac, and your own other Mac once",
  (await tid("tree-presence").textContent()) === "BM" &&
    (await tid("tree-presence").getAttribute("title")) === "Bob Mbeki — editing now" &&
    chipRow === "/docs/Library/other.md" &&
    hereNow.includes("Bob Mbeki") &&
    hereNow.includes("on Bob's Air · editing Library/other.md") &&
    hereNow.includes("Studio") &&
    !hereNow.includes("on Studio"),
);

/* 16a — the title row's facepile: who is in the open note, up to three faces
   and then +N, the same person on two Macs once, the names on hover */
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
await page.locator('[data-tree-path="/docs/Library/notes.md"]').click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").textContent()) === "notes");
const noFacesAlone = (await tid("note-facepile").count()) === 0;
const here = (deviceId, name) => ({
  deviceId,
  memberId: `m-${name.split(" ")[0].toLowerCase()}`,
  name,
  device: `${name}'s Mac`,
  path: "Library/notes.md",
  ts: Date.now(),
});
await setStatuses([
  status({
    presence: [
      here("d-bob", "Bob Mbeki"),
      here("d-bob-2", "Bob Mbeki"),
      here("d-ana", "Ana Lima"),
      here("d-cy", "Cy"),
      here("d-dee", "Dee"),
      { ...here("d-eve", "Eve"), path: "Library/other.md" },
    ],
  }),
]);
await poll(async () => (await tid("note-facepile").count()) === 1);
const faces = await tid("note-facepile").locator(".avatar").allTextContents();
const facesTitle = await tid("note-facepile").getAttribute("title");
await setStatuses([status()]);
await poll(async () => (await tid("note-facepile").count()) === 0);
step(
  "facepile: nobody else here, no faces; four people in this note (Bob on two Macs) → BM, AL, +2, the names on hover; somebody in another note isn't counted",
  noFacesAlone &&
    faces.join(",") === "BM,AL,+2" &&
    facesTitle === "In this note: Bob Mbeki, Ana Lima, Cy, Dee",
  `${faces.join(",")} · ${facesTitle}`,
);

/* 16b — leases: a document another Mac holds opens view-only under a banner,
   and Take over is one command that hands the lease here. The engine names
   the holder the way presence does — your own other Mac as a Mac, flagged —
   and the path is the lease's lowercased key. */
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
await page.locator('[data-tree-path="/docs/Library/other.md"]').click();
await poll(async () => (await page.locator(".ProseMirror h1").first().textContent())?.includes("Other"));
const editable = () => page.locator(".milkdown .ProseMirror").first().getAttribute("contenteditable");
await poll(async () => (await editable()) === "true");
const bobsLease = { path: "library/other.md", deviceId: "d-bob", memberId: "m-0000b0b0", name: "Bob Mbeki", device: "Bob's Air", own: false, until: Date.now() + 90_000 };
await setStatuses([status({ leases: [bobsLease] })]);
await poll(async () => (await tid("lease-banner").count()) === 1);
await poll(async () => (await editable()) === "false");
const leaseText = await tid("lease-banner-text").textContent();
await page.screenshot({ path: SHOTS + "cloud-16-lease.png" });
const before16b = await page.evaluate(() => window.__fs.get("/docs/Library/other.md"));
await page.locator(".milkdown .ProseMirror").first().click();
await page.keyboard.type("typed while held");
await page.waitForTimeout(900);
const after16b = await page.evaluate(() => window.__fs.get("/docs/Library/other.md"));
await tid("lease-take-over").click();
await poll(async () => (await tid("lease-banner").count()) === 0);
await poll(async () => (await editable()) === "true");
const take = await lastCall("cloud_take_over");
// Your own other Mac: the same banner, saying so rather than naming you.
await setStatuses([status({ leases: [{ ...bobsLease, deviceId: "d-studio", memberId: "m-00000001", name: "Studio", device: "Studio", own: true }] })]);
await poll(async () => (await tid("lease-banner").count()) === 1);
const ownText = await tid("lease-banner-text").textContent();
// A lease on some other document is not a lock on this one.
await setStatuses([status({ leases: [{ ...bobsLease, path: "library/notes.md" }] })]);
await poll(async () => (await tid("lease-banner").count()) === 0);
step(
  "leases: Bob's document opens view-only ('Bob Mbeki is editing — view only'), typing writes nothing, Take over hands it here; your own other Mac is named as one",
  leaseText === "Bob Mbeki is editing — view only" &&
    before16b === after16b &&
    take?.args.root === "/docs" &&
    take?.args.path === "/docs/Library/other.md" &&
    ownText === "Open on your other device, Studio — view only" &&
    (await editable()) === "true",
);
await setStatuses([status()]);
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);

/* 17 — Devices, a page of the window. The superadmin's own Mac is a device
   like anybody's — listed, tagged this Mac, never offered for signing out —
   and the way back in after every device is lost is the Cloudflare account,
   never a token to keep */
await tid("cloud-page-devices").click();
await poll(async () => (await tid("device-list").count()) === 1);
const devicesTabOpen =
  (await tid("cloud-page-devices").getAttribute("aria-current")) === "page" &&
  (await tid("cloud-page-title").textContent()) === "Devices" &&
  (await page.locator('[data-page="devices"]').isVisible());
const devicesPane = await dialog("Cloud").textContent();
step(
  "Devices (the superadmin): the window's Devices page; this Mac is a row, tagged and never offered for signing out; losing every device is answered by the Cloudflare account; no token anywhere",
  devicesTabOpen &&
    (await tid("device-add").count()) === 1 &&
    (await tid("device-t-this-mac").textContent()).includes("this Mac") &&
    (await tid("device-sign-out-t-this-mac").count()) === 0 &&
    (await tid("lose-every-device").textContent()).includes("Recover with your Cloudflare account") &&
    !devicesPane.includes(TOKEN) &&
    (await calls("cloud_device_code")).length === 0,
);
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 18 — history: the one thing only a connected workspace puts on the rail —
   a version another Mac mirrored, read like a local one and restored as the
   new current state. That is
   the whole of it: the file list carries no history to fall back on, and
   nothing here asks it for a revision. drive-versions.mjs walks the rail
   itself; this is the part a folder on its own never has. */
await page.evaluate(() => {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  window.__versions.histories["/docs/Library/other.md"] = {
    root: "/docs/Library",
    currentHash: "a".repeat(64),
    versions: [
      {
        ts: midnight.getTime() + 9 * 3600000,
        hash: "a".repeat(64),
        size: 30,
        by: "Test Mac",
        reason: "closing",
        label: null,
        pinned: false,
        restoredFrom: null,
        path: "other.md",
        source: "local",
        current: true,
      },
      {
        ts: midnight.getTime() - 86400000 + 16 * 3600000,
        hash: "f".repeat(64),
        size: 25,
        by: "Sherin's iMac",
        reason: "interval",
        label: null,
        pinned: false,
        restoredFrom: null,
        path: "other.md",
        source: "cloud",
        current: false,
      },
    ],
  };
  window.__versions.blobs["f".repeat(64)] = "# Other\n\nwritten on the iMac\n";
});
await page.locator('[data-tree-path="/docs/Library/other.md"]').click({ button: "right" });
await poll(async () => (await page.locator(".sidebar-menu-item", { hasText: "Version history" }).count()) === 1);
await page.locator(".sidebar-menu-item", { hasText: "Version history" }).click();
await poll(async () => (await tid("history-rail").count()) === 1);
await poll(async () => (await page.locator('[data-source="cloud"]').count()) === 1);
const whereHistoryLives = await tid("history-trust").textContent();

// It says which Mac and why, reads through the version store like any other
// version, compares — and restores by TEXT, because the local store never
// saw those bytes.
const mirrored = page.locator('[data-source="cloud"]');
const mirroredRow = await mirrored.textContent();
await mirrored.click();
await poll(async () => (await tid("version-preview").innerText()).includes("written on the iMac"));
const mirroredRead = await lastVersionCall("versions_read");
const mirroredComparable = (await tid("show-changes").count()) === 1;
await tid("restore-version").click();
await poll(
  async () => (await page.evaluate(() => window.__fs.get("/docs/Library/other.md"))) === "# Other\n\nwritten on the iMac\n",
);
const cloudRestore = await lastVersionCall("versions_restore_file");
step(
  "history: another Mac's version rides the same rail, read where it lives and restored by its text",
  // The merge itself happens in Rust (versions_history walks both stores
  // there), so what the frontend can be held to is the rows and how each reads.
  whereHistoryLives.includes("1 here · 1 in the cloud") &&
    mirroredRow.includes("Sherin's iMac") &&
    mirroredRead.args.hash === "f".repeat(64) &&
    mirroredComparable &&
    cloudRestore.args.hash === null &&
    cloudRestore.args.text === "# Other\n\nwritten on the iMac\n" &&
    // The file list is out of the history business entirely.
    (await page.evaluate(() =>
      window.__cloud.calls.every((c) => c.cmd !== "cloud_history" && c.cmd !== "cloud_revision"),
    )),
  `${whereHistoryLives} / ${mirroredRow}`,
);
await page.screenshot({ path: SHOTS + "cloud-05-history.png" });
await page.locator(".history-rail-close").click();
await poll(async () => (await tid("history-rail").count()) === 0);

/* 19 — disconnect: inline confirm, then the Cloud window is back to its doors, no dot */
await tid("sync-status").click();
await poll(async () => (await tid("disconnect").count()) === 1);
await tid("disconnect").click();
await poll(async () => (await tid("disconnect-confirm").count()) === 1);
await tid("disconnect-yes").click();
await poll(async () => (await calls("cloud_disconnect")).length === 1);
await poll(async () => (await tid("connect-domain").count()) === 1);
step(
  "disconnect: asks inline, then the workspace is local again",
  (await lastCall("cloud_disconnect")).args.root === "/docs" && (await tid("sync-status").count()) === 0,
);

/* 20 — the bound outcome with this folder's marker: Resume syncing this folder */
await setCloud({
  marker: { domain: "notes.example.com", wsId: "w-1", layout: "library" },
  probe: {
    workerVersion: WORKER_VERSION,
    bundledVersion: WORKER_VERSION,
    workspace: {
      id: "w-1",
      name: "Notes",
      createdAt: new Date(Date.now() - 12 * 86400000).toISOString(),
      createdBy: { deviceId: "d-imac", deviceName: "Sherin's iMac" },
    },
  },
});
await tid("connect-domain").click();
await poll(async () => (await dialog("Create a workspace").count()) === 1);
await tid("domain-input").fill("notes.example.com");
await tid("person-name-input").fill("Ada");
await tid("person-email-input").fill("ada@example.com");
await poll(async () => (await tid("probe-button").isEnabled()));
await tid("probe-button").click();
await poll(async () => (await tid("probe-outcome").count()) === 1);
const boundText = await tid("probe-outcome").textContent();
const boundOk =
  boundText.includes("already holds “Notes”") &&
  boundText.includes("Sherin's iMac") &&
  boundText.includes("12 d ago") &&
  (await tid("download-here").count()) === 1 &&
  (await tid("resume-folder").count()) === 1 &&
  (await tid("connect-upload").count()) === 0;
await tid("resume-folder").click();
await poll(async () => (await tid("setup-done").count()) === 1);
step(
  "bound + marker: 'already holds Notes (created on Sherin's iMac, 12 d ago)', Download and Resume offered, no Connect; Resume adopts the folder",
  boundOk && (await lastCall("cloud_resume")).args.root === "/docs" && (await lastCall("cloud_resume")).args.token === RECOVERED,
);
await page.screenshot({ path: SHOTS + "cloud-06-wizard-bound.png" });
await page.locator(".modal-btn", { hasText: "Done" }).click();
await poll(async () => (await tid("sync-status").count()) === 1);

/* 21 — Delete everything: erase needs the domain typed, then the teardown prompt */
await tid("sync-status").click();
await poll(async () => (await tid("cloud-page-delete").count()) === 1);
await tid("cloud-page-delete").click();
await poll(async () => (await tid("wipe-button").count()) === 1);
const wipeDisabled = await tid("wipe-button").isDisabled();
await tid("wipe-confirm-input").fill("notes.example.com");
await poll(async () => await tid("wipe-button").isEnabled());
await tid("wipe-button").click();
await poll(async () => (await tid("wipe-done").count()) === 1);
const teardownPrompt = await tid("teardown-prompt").textContent();
step(
  "wipe: disabled until the domain is typed; erases, reports the count, and hands over the teardown prompt without a token",
  wipeDisabled &&
    (await tid("wipe-done").textContent()).includes("Erased 42 objects") &&
    teardownPrompt.includes("wrangler@4 delete --name doklin-notes-example-com") &&
    teardownPrompt.includes("r2 bucket delete doklin-notes-example-com") &&
    !teardownPrompt.includes(TOKEN) &&
    (await tid("sync-status").count()) === 0,
);
await page.screenshot({ path: SHOTS + "cloud-07-teardown.png" });
await page.locator(".modal-btn", { hasText: "Done" }).click();
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 22a — a Mac that already has the domain's workspace is never asked to
   trade a key for it: the probe's outcome offers nothing, and the card says
   where the copy is and opens it */
await setStatuses([status({ root: "/Users/me/Doklin/Notes", name: "Notes", wsId: "w-1" })]);
await setCloud({ marker: null });
await openPanelFromGear();
await tid("recover-domain").click();
await poll(async () => (await dialog("Recover a workspace").count()) === 1);
await tid("endpoint-input").fill("https://notes.example.com");
await tid("person-name-input").fill("Ada");
await tid("person-email-input").fill("ada@example.com");
await poll(async () => (await tid("setup-prompt").count()) === 1);
const recoversBefore = (await calls("cloud_recover")).length;
await tid("probe-button").click();
await poll(async () => (await tid("held-copy").count()) === 1);
const heldKeyText = (await tid("held-copy").textContent()).replace(/\s+/g, " ");
step(
  "recover, this Mac already syncing that domain: the probe's outcome offers no Download, and the card names the copy and its folder, says the key hasn't been used, and offers Open it",
  (await tid("download-here").count()) === 0 &&
    (await tid("held-open").count()) === 1 &&
    heldKeyText.includes("This Mac already syncs “Notes”") &&
    heldKeyText.includes("/Users/me/Doklin/Notes") &&
    heldKeyText.includes("the key hasn’t been used") &&
    (await calls("cloud_recover")).length === recoversBefore,
  heldKeyText.slice(0, 120),
);
await page.screenshot({ path: SHOTS + "cloud-07a-held-key.png" });
await dialog("Recover a workspace").getByLabel("Close").click();
await poll(async () => (await dialog("Recover a workspace").count()) === 0);
await setStatuses([]);

/* 22 — recover: the address and who you are, a prompt that has an agent
   put a fresh key on the worker, the bound outcome, and one click trades the
   key and downloads into its own folder under ~/Doklin — no folder is asked
   for, and nobody types a token */
await setCloud({ marker: null });
await openPanelFromGear();
await tid("recover-domain").click();
await poll(async () => (await dialog("Recover a workspace").count()) === 1);
await tid("endpoint-input").fill("https://notes.example.com");
await tid("person-name-input").fill("Ada");
await tid("person-email-input").fill("ada@example.com");
await poll(async () => (await tid("setup-prompt").count()) === 1);
const recoverPrompt = await tid("setup-prompt").textContent();
const recoverPromptOk =
  recoverPrompt.includes("secret put OWNER_TOKEN --name doklin-notes-example-com") &&
  recoverPrompt.includes(TOKEN) &&
  recoverPrompt.includes("KEY SET: https://notes.example.com") &&
  (await tid("token-input").count()) === 0;
await tid("probe-button").click();
await poll(async () => (await tid("probe-outcome").count()) === 1);
const joinOutcome =
  (await tid("download-here").count()) === 1 && (await tid("resume-folder").count()) === 0;
const pickerOpens = () => page.evaluate(() => window.__cloud.pickerOpens ?? 0);
const pickersBefore = await pickerOpens();
await tid("download-here").click();
await poll(async () => (await dialog("Recover a workspace").count()) === 0);
await poll(async () => (await page.locator(".sidebar-header-name").textContent()) === "Notes");
const joinCall = await lastCall("cloud_join");
const recoveredWith = await lastCall("cloud_recover");
step(
  "recover: the prompt sets the key by the worker's name and nothing else; the bound outcome offers only Download; the key is traded as the person named, and the download — with that sign-in — asks for no folder, lands in ~/Doklin/Notes and opens",
  recoverPromptOk &&
    joinOutcome &&
    recoveredWith.args.key === TOKEN &&
    recoveredWith.args.email === "ada@example.com" &&
    (await pickerOpens()) === pickersBefore &&
    !("destParent" in joinCall.args) &&
    joinCall.args.token === RECOVERED &&
    (await page.evaluate(() => window.__cloud.statuses.at(-1).root)) === "/Users/me/Doklin/Notes" &&
    (await tid("setup-done").count()) === 0 &&
    (await tid("sync-status").count()) === 1,
);
await page.screenshot({ path: SHOTS + "cloud-08-joined.png" });

/* 22b — a Mac that disconnected comes back with a code. The folder that is
   open already is that workspace, so the join does not download a second copy
   beside it: it offers to resume the folder in place, with the credential the
   code just bought — the only way back for a Mac that never held a token
   anybody could type */
await setStatuses([]);
const boundTo = await page.evaluate(() => window.__cloud.probe.workspace.id);
await setCloud({ marker: { domain: "notes.example.com", wsId: boundTo }, invite: INVITE });
const joinsBefore = (await calls("cloud_join")).length;
await openPanelFromGear();
await tid("join-with-invite").click();
await poll(async () => (await dialog("Join a workspace").count()) === 1);
await paste("code-input", INVITE.blob);
await poll(async () => (await tid("endpoint-input").inputValue()) === INVITE.endpoint);
await tid("redeem-button").click();
await poll(async () => (await tid("resume-folder").count()) === 1);
const backAs = (await tid("redeemed-as").textContent()).replace(/\s+/g, " ");
const backOffered =
  (await tid("download-here").count()) === 1 &&
  (await tid("download-again").count()) === 0 &&
  (await tid("redeem-button").count()) === 0 &&
  (await calls("cloud_join")).length === joinsBefore;
const openFolder = await page.evaluate(() => window.__cloud.calls.filter((c) => c.cmd === "cloud_marker").at(-1).args.root);
await tid("resume-folder").click();
await poll(async () => (await tid("setup-done").count()) === 1);
const resumedWith = await lastCall("cloud_resume");
step(
  "join with a code, the open folder already that workspace: nothing is downloaded — Resume and Download are offered, and Resume adopts the folder with the credential the code bought",
  backOffered &&
    backAs.includes("You’re in as Bob") &&
    backAs.includes("already is this workspace") &&
    resumedWith.args.root === openFolder &&
    resumedWith.args.endpoint === INVITE.endpoint &&
    resumedWith.args.token === INVITE.token &&
    (await calls("cloud_join")).length === joinsBefore,
  backAs.trim().slice(0, 90),
);
await page.screenshot({ path: SHOTS + "cloud-08b-back-with-a-code.png" });
await page.locator(".modal-btn", { hasText: "Done" }).click();
await poll(async () => (await tid("sync-status").count()) === 1);

/* 23 — joining with an invite: one paste fills both boxes, a bad code costs
   nothing, and Join is the whole of it — the code is traded for this Mac's
   own credential, the workspace downloads with THAT (never the owner's) and
   opens. A download that dies after the code is spent offers the download
   again, never another redeem */
await setStatuses([]); // back to a Mac with nothing connected
await setCloud({ marker: null, invite: { ...INVITE, error: "that code doesn't work — it may have been used already, or run out. Get a fresh one." } });
await openPanelFromGear();
await tid("join-with-invite").click();
await poll(async () => (await dialog("Join a workspace").count()) === 1);
// The line as it arrives in a chat client, pasted into the code box alone.
await paste("code-input", `Come and join us:\n\n  ${INVITE.blob}  .`);
await poll(async () => (await tid("endpoint-input").inputValue()) === INVITE.endpoint);
const pasteFilledBoth = (await tid("code-input").inputValue()) === INVITE.code;

await tid("redeem-button").click();
await poll(async () => (await tid("setup-error").count()) === 1);
const refusedKindly =
  (await tid("setup-error").textContent()).startsWith("That code doesn't work") &&
  (await tid("redeem-button").count()) === 1 &&
  (await tid("redeemed-as").count()) === 0 &&
  (await tid("code-input").isEnabled());
// What is typed next was refused by nobody.
await tid("code-input").fill(INVITE.code.slice(0, -1));
const refusalGoes = await poll(async () => (await tid("setup-error").count()) === 0);
await tid("code-input").fill(INVITE.code);

// The code is good, and the download dies: the credential is kept.
await setCloud({ invite: INVITE, joinError: "couldn't reach notes.example.com: timed out" });
await tid("redeem-button").click();
await poll(async () => (await tid("redeemed-as").count()) === 1);
const redeemedAs = await tid("redeemed-as").textContent();
const keptTheCredential =
  (await tid("setup-error").textContent()).includes("timed out") &&
  (await tid("redeem-button").count()) === 0 &&
  (await tid("download-again").count()) === 1 &&
  (await tid("code-input").isDisabled()) &&
  (await calls("cloud_redeem")).filter((c) => c.args.code === INVITE.code).length >= 1;
const redeemsSoFar = (await calls("cloud_redeem")).length;
await page.screenshot({ path: SHOTS + "cloud-09-invite.png" });
await tid("download-again").click();
await poll(async () => (await dialog("Join a workspace").count()) === 0);
await poll(async () => (await page.locator(".sidebar-header-name").textContent()) === "Notes");
const redeemJoin = await lastCall("cloud_join");
step(
  "join with an invite: one paste fills both boxes, a refused code spends nothing; Join trades the code and downloads with the member's own token; a download that fails afterwards is retried without another redeem; then the workspace opens",
  pasteFilledBoth &&
    refusedKindly &&
    refusalGoes &&
    redeemedAs.includes("Bob") &&
    keptTheCredential &&
    (await calls("cloud_redeem")).length === redeemsSoFar &&
    (await lastCall("cloud_redeem")).args.code === INVITE.code &&
    redeemJoin.args.token === INVITE.token &&
    redeemJoin.args.token !== TOKEN &&
    !("destParent" in redeemJoin.args) &&
    (await tid("sync-status").count()) === 1,
  redeemedAs.trim(),
);
await page.screenshot({ path: SHOTS + "cloud-09-redeemed.png" });

/* 23a — a code for a domain this Mac already has is never traded: a copy
   that syncs is opened instead, and one that has stopped is disconnected
   first, then the code is traded and the workspace comes down afresh */
const joinedRoot = await page.evaluate(() => window.__cloud.statuses.at(-1).root);
const openJoinDoor = async () => {
  await page.locator(".sidebar-header-button").click();
  await tid("sidebar-menu-join").click();
  await poll(async () => (await dialog("Join a workspace").count()) === 1);
  await paste("code-input", INVITE.blob);
  await poll(async () => (await tid("endpoint-input").inputValue()) === INVITE.endpoint);
};
const tradesBefore = (await calls("cloud_redeem")).length;
await openJoinDoor();
await tid("redeem-button").click();
await poll(async () => (await tid("held-copy").count()) === 1);
const heldCodeText = (await tid("held-copy").textContent()).replace(/\s+/g, " ");
const heldOffersOpen =
  (await tid("held-open").count()) === 1 &&
  (await tid("held-disconnect").count()) === 0 &&
  (await tid("redeem-button").count()) === 0 &&
  heldCodeText.includes("This Mac already syncs “Notes”") &&
  heldCodeText.includes(joinedRoot) &&
  heldCodeText.includes("the code hasn’t been used") &&
  (await calls("cloud_redeem")).length === tradesBefore;
await page.screenshot({ path: SHOTS + "cloud-09a-held-code.png" });
await tid("held-open").click();
await poll(async () => (await dialog("Join a workspace").count()) === 0);
step(
  "join, this Mac already syncing that domain: Join asks first and trades nothing — the card names the copy and its folder, says the code hasn't been used, and Open it closes the door on that workspace",
  heldOffersOpen &&
    (await calls("cloud_redeem")).length === tradesBefore &&
    (await page.locator(".sidebar-header-name").textContent()) === "Notes",
  heldCodeText.slice(0, 120),
);

// Its sign-in refused: disconnect it, then the code is traded after all.
await setStatuses((await page.evaluate(() => window.__cloud.statuses)).map((s) => ({ ...s, phase: "revoked" })));
const mark = (await page.evaluate(() => window.__cloud.calls.length));
await openJoinDoor();
await tid("redeem-button").click();
await poll(async () => (await tid("held-disconnect").count()) === 1);
const stoppedText = (await tid("held-copy").textContent()).replace(/\s+/g, " ");
const stoppedOffers =
  stoppedText.includes("This Mac’s copy of “Notes” has stopped syncing") &&
  (await tid("held-disconnect").textContent()).trim() === "Disconnect it and join" &&
  (await tid("held-open").count()) === 0 &&
  (await calls("cloud_redeem")).length === tradesBefore;
await page.screenshot({ path: SHOTS + "cloud-09a-held-stopped.png" });
await tid("held-disconnect").click();
await poll(async () => (await dialog("Join a workspace").count()) === 0);
await poll(async () => (await page.locator(".sidebar-header-name").textContent()) === "Notes");
const order = await page.evaluate(
  (from) => window.__cloud.calls.slice(from).map((c) => c.cmd).filter((c) => ["cloud_disconnect", "cloud_redeem", "cloud_join"].includes(c)),
  mark,
);
const letGoOf = (await calls("cloud_disconnect")).at(-1);
step(
  "join, this Mac's copy stopped (its sign-in refused): the card says so and offers Disconnect it and join — which disconnects that copy, then trades the code and downloads",
  stoppedOffers &&
    order.join(",") === "cloud_disconnect,cloud_redeem,cloud_join" &&
    letGoOf.args.root === joinedRoot &&
    (await lastCall("cloud_redeem")).args.code === INVITE.code &&
    (await lastCall("cloud_join")).args.token === INVITE.token &&
    (await page.evaluate(() => window.__cloud.statuses.every((s) => s.phase !== "revoked"))),
  `${stoppedText.slice(0, 80)} · ${order.join(",")}`,
);

/* 23b — the switcher: the workspace goes by its own name, and its menu lists
   the workspaces this Mac belongs to — the open one ticked, another one click
   away — with the door to join one more */
await setStatuses([
  ...(await page.evaluate(() => window.__cloud.statuses)),
  status({ root: "/docs", name: "Team docs", domain: "team.example.com", endpoint: "https://team.example.com" }),
]);
await page.locator(".sidebar-header-button").click();
await poll(async () => (await tid("sidebar-menu-workspace").count()) === 2);
const wsListed = (await tid("sidebar-menu-workspace").allTextContents()).map((t) => t.trim());
const wsTicked = await page.locator('[data-testid="sidebar-menu-workspace"][aria-checked="true"]').textContent();
const joinDoor = (await tid("sidebar-menu-join").textContent()).trim();
await page.screenshot({ path: SHOTS + "cloud-09b-switcher.png" });
await tid("sidebar-menu-workspace").filter({ hasText: "Team docs" }).click();
await poll(async () => (await page.locator(".sidebar-header-name").textContent()) === "Team docs");
await poll(async () => (await page.locator('[data-tree-path="/docs/Library/other.md"]').count()) === 1);
step(
  "switcher: the menu lists this Mac's workspaces by name with the open one ticked and Join a workspace… under them; picking another opens it",
  wsListed.some((t) => t.endsWith("Notes")) &&
    wsListed.some((t) => t.endsWith("Team docs")) &&
    wsTicked.trim().endsWith("Notes") &&
    joinDoor === "Join a workspace…",
  wsListed.join(" · "),
);
/* …where the window made smaller keeps the tab in front whole */
await page.locator('[data-tree-path="/docs/Library/other.md"]').click();
await poll(async () => (await page.locator(".tab.is-active .tab-label").innerText()) === "other" && (await page.locator(".ProseMirror").count()) === 1);
await settle();
const wide = page.viewportSize();
await page.setViewportSize({ width: 620, height: wide.height });
await settle();
const cutOff = await page.evaluate(() => {
  const [strip, tab] = [".tab-strip", ".tab.is-active"].map((s) => document.querySelector(s).getBoundingClientRect());
  return { overflows: document.querySelector(".tab-strip").scrollWidth > strip.width + 1, left: Math.round(tab.left - strip.left), right: Math.round(strip.right - tab.right) };
});
await page.screenshot({ path: SHOTS + "cloud-09c-narrower.png" });
await page.setViewportSize(wide);
await settle();
step("a window made smaller keeps the tab in front whole", cutOff.overflows && cutOff.left >= 0 && cutOff.right >= 0, JSON.stringify(cutOff));

/* …and back with a note open, to a workspace with no tab of its own: its
   editor closes as the window says whose Drive links it shows now */
await page.locator(".sidebar-header-button").click();
await tid("sidebar-menu-workspace").filter({ hasText: "Notes" }).click();
await poll(async () => (await page.locator(".sidebar-header-name").count()) === 0 || (await page.locator(".sidebar-header-name").textContent()) === "Notes");
await settle();
step(
  "switcher, with a note open: the workspace with no tab of its own opens, its sidebar there and no note open",
  (await page.locator(".sidebar-header-name").count()) === 1 &&
    (await page.locator(".tab").count()) === 0 &&
    (await page.locator(".ProseMirror").count()) === 0 &&
    pageErrors.length === 0,
  pageErrors.join(" | "),
);
await setStatuses((await page.evaluate(() => window.__cloud.statuses)).filter((s) => s.root !== "/docs"));

/* 24 — People, devices and agents: a page each in the Cloud window, under
   People on its rail, and a door for each in the workspace menu that opens
   the window at that page. The three are drawn alike: what the page is, its
   one button beside that, and a line for each person, device or agent */
const openAccess = async (door) => {
  await page.locator(".sidebar-header-button").click();
  await poll(async () => (await tid(`sidebar-menu-${door}`).count()) === 1);
  await tid(`sidebar-menu-${door}`).click();
};
const pane = (p) => page.locator(`[data-page="${p}"]`);
const words = async (id) => ((await tid(id).textContent()) ?? "").replace(/\s+/g, " ").trim();
/** What a person's ⋯ menu offers; none, and it has no button. */
const offers = async (person) => {
  if ((await tid(`person-more-${person}`).count()) === 0) return "";
  await tid(`person-more-${person}`).click();
  await poll(async () => (await page.locator(".tree-context-menu").count()) === 1);
  const items = (await page.locator('.tree-context-menu [role="menuitem"]').allTextContents()).map((t) => t.trim());
  await tid(`person-more-${person}`).click();
  await poll(async () => (await page.locator(".tree-context-menu").count()) === 0);
  return items.join("|");
};
const pick = async (person, item) => {
  await tid(`person-more-${person}`).click();
  await page.locator('.tree-context-menu [role="menuitem"]', { hasText: item }).click();
};
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
const railGroup = await tid("cloud-page-people").evaluate((el) => el.closest(".cloud-rail-group")?.querySelector(".cloud-rail-label")?.textContent ?? "");
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
await page.locator(".sidebar-header-button").click();
await poll(async () => (await tid("sidebar-menu-people").count()) === 1);
const doors = [];
for (const door of ["people", "devices", "agents"]) doors.push((await tid(`sidebar-menu-${door}`).textContent()).trim());
await tid("sidebar-menu-people").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
await poll(async () => (await tid("people-list").count()) === 1);
const selected = async (tab) => (await tid(`cloud-page-${tab}`).getAttribute("aria-current")) === "page";
const railName = async (tab) => ((await tid(`cloud-page-${tab}`).locator(".cloud-rail-text").textContent()) ?? "").trim();
/** The page's one button is in its head, beside its title. */
const inHead = async (id) => (await page.locator(`.cloud-page-head [data-testid="${id}"]`).count()) === 1;
step(
  "People, devices and agents: a page each under People on the Cloud window's rail, and a door for each in the workspace menu; People… opens the window on People — what it is, with Invite someone beside it — with the agents a click away",
  railGroup === "People" &&
    doors.join("|") === "People…|Devices…|Agents…" &&
    (await railName("people")) === "People" &&
    (await railName("devices")) === "Devices" &&
    (await railName("agents")) === "Agents" &&
    (await selected("people")) &&
    !(await selected("devices")) &&
    !(await selected("agents")) &&
    (await pane("people").isVisible()) &&
    !(await pane("devices").isVisible()) &&
    !(await pane("agents").isVisible()) &&
    (await words("cloud-page-title")) === "People" &&
    (await words("cloud-page-lede")) === "Everyone in Notes. Owners invite people and remove them." &&
    (await inHead("invite-open")),
);

/* 24a — People: one line for each, their role at its end and no device on
   it; the superadmin is listed as you, with nothing to change; an invite is
   a line to send, on screen once */
const ownerRow = await words("person-m-owner");
const bobRow = await words("person-m-bob");
const ownerOffers = await offers("m-owner");
const bobOffers = await offers("m-bob");

await tid("invite-open").click();
await poll(async () => (await tid("invite-form").count()) === 1);
const inviteDoorGone = (await tid("invite-open").count()) === 0;
await tid("invite-email").fill("BOB@example.com");
const noteForBob = await words("invite-note");
await tid("invite-email").fill("carol@example.com");
const noteForCarol = await words("invite-note");
await tid("invite-name").fill("Carol");
await tid("invite-days").selectOption("30");
await tid("invite-send").click();
await poll(async () => (await tid("minted-invite").count()) === 1);
const shownLine = await words("invite-line");
const inviteTerms = await words("invite-terms");
const inviteCall = await lastCall("cloud_invite");
await tid("copy-invite-line").click();
const copiedLine = await poll(async () => await page.evaluate(() => navigator.clipboard.readText()));
await tid("copy-invite-code").click();
const copiedCode = await poll(async () => {
  const text = await page.evaluate(() => navigator.clipboard.readText());
  return text.startsWith("dkln-") ? text : null;
});
await poll(async () => (await tid("invited-list").count()) === 1);
await page.screenshot({ path: SHOTS + "cloud-10-people.png" });
step(
  "People: a line each, with the role at its end and no device among them; you are first, with nothing to change; an invite says what it comes to for the address typed, and is a line shown once, copied whole or as its code; whoever is invited is listed apart from those here",
  ownerRow.includes("Ada") &&
    ownerRow.includes("you") &&
    ownerRow.endsWith("Superadmin") &&
    ownerOffers === "" &&
    bobRow.includes("bob@example.com") &&
    bobRow.endsWith("Member") &&
    bobOffers === "See 1 device|See 1 agent|Make an owner…|Make a sign-in code…|Remove from Notes…" &&
    (await pane("people").locator('[data-testid^="device-"]').count()) === 0 &&
    !(await words("people-list")).includes("MacBook") &&
    inviteDoorGone &&
    noteForBob.startsWith("Bob") &&
    noteForBob.includes("is in Notes already") &&
    noteForCarol.startsWith("They join with one line you send them.") &&
    inviteTerms.includes("It works once, for 30 days") &&
    inviteCall.args.days === 30 &&
    shownLine === "doklin-invite https://notes.example.com dkln-9F4TR-2QWXM-7NBKD-5HGVZ" &&
    copiedLine === `${shownLine}\nNo Doklin app? Open https://notes.example.com/app and paste the line above.` &&
    copiedCode === "dkln-9F4TR-2QWXM-7NBKD-5HGVZ" &&
    (await words("invited-list")).includes("carol@example.com · the code runs out in 30 days") &&
    !(await words("people-list")).includes("carol@example.com"),
  `${bobRow} — ${bobOffers} — ${inviteTerms}`,
);

/* 24a — Add a device: one click makes a code, the line is shown once and
   copied whole, and nothing in it is a token */
await tid("minted-done").click();
await tid("cloud-page-devices").click();
await poll(async () => (await tid("device-add").count()) === 1);
const deviceDoor = await inHead("device-add");
await tid("device-add").click();
await poll(async () => (await tid("minted-device").count()) === 1);
const deviceLine = (await tid("device-line").textContent()).trim();
const deviceTerms = await words("device-terms");
await tid("copy-device-line").click();
const copiedDeviceLine = await poll(async () => {
  const text = await page.evaluate(() => navigator.clipboard.readText());
  return text.startsWith("doklin-invite ") && text.includes("D3V1C") ? text : null;
});
const deviceCodeCall = await lastCall("cloud_device_code");
const openRoot = await page.evaluate(() => window.__cloud.statuses.at(-1).root);
step(
  "Devices: Add a device makes a one-time code and shows its line once — the line an invite is, good for an hour, pasted under Join a workspace on the other Mac or iPhone, or at /app in a browser — and the door is gone while it is on screen",
  deviceDoor &&
    deviceCodeCall.args.root === openRoot &&
    deviceLine === "doklin-invite https://notes.example.com dkln-D3V1C-2QWXM-7NBKD-5HGVZ" &&
    copiedDeviceLine === deviceLine &&
    !deviceLine.includes(TOKEN) &&
    (await words("minted-device")).includes("Paste this line on the other device") &&
    deviceTerms.includes("On a Mac or an iPhone, open Doklin and choose Join a workspace.") &&
    deviceTerms.includes("In a browser, open https://notes.example.com/app.") &&
    deviceTerms.includes("It works once, for 1 h, and signs that device in as you.") &&
    (await tid("device-add").count()) === 0,
  deviceLine,
);
await page.screenshot({ path: SHOTS + "cloud-10a-add-device.png" });
await tid("minted-device-done").click();
await poll(async () => (await tid("device-add").count()) === 1);

/* 24b — an owner is shown everybody's devices, apart from their own: under
   the person each belongs to, a click from that person's row */
const ownOnly = (await tid("devices-whose-mine").getAttribute("aria-pressed")) === "true" && (await tid("device-t-bob-1").count()) === 0;
await tid("cloud-page-people").click();
await poll(async () => await tid("people-list").isVisible());
await pick("m-bob", "See 1 device");
await poll(async () => (await tid("devices-of-m-bob").count()) === 1);
const bobsDevices = await words("devices-of-m-bob");
const mineApart = (await selected("devices")) && (await tid("device-list").count()) === 0 && (await tid("device-t-this-mac").count()) === 0;
await page.screenshot({ path: SHOTS + "cloud-10c-devices-others.png" });
await tid("device-sign-out-t-bob-1").click();
const signOutSays = await words("device-asked-t-bob-1");
await tid("device-asked-t-bob-1-yes").click();
// His last one gone, there is nobody else's to show, so no choice of list.
await poll(async () => (await tid("devices-whose").count()) === 0);
const bobRevoked = await lastCall("cloud_revoke_device");
step(
  "Devices (an owner): the page opens on your own; See 1 device on Bob's row leads to other people's, under his name; signing one out says its copy goes; with none left the page is your own list again",
  ownOnly &&
    mineApart &&
    bobsDevices.includes("Bob’s MacBook") &&
    signOutSays.includes("deletes what it keeps of Notes") &&
    bobRevoked.args.tokenId === "t-bob-1" &&
    (await tid("device-list").count()) === 1 &&
    (await tid("device-t-this-mac").count()) === 1,
  bobsDevices,
);

/* 24b′ — and each way of taking access away takes exactly one thing */
await tid("cloud-page-people").click();
await poll(async () => await tid("people-list").isVisible());
const bobKept = (await tid("person-m-bob").count()) === 1;
const carolOffers = await offers("m-new-1");
await pick("m-new-1", "Withdraw the code…");
const withdrawSays = await words("withdraw-m-new-1");
await tid("withdraw-m-new-1-yes").click();
await poll(async () => (await words("person-m-new-1")).includes("no code is waiting"));
const carolKept = (await tid("invited-list").locator('[data-testid="person-m-new-1"]').count()) === 1;
const withoutCode = await offers("m-new-1");
await pick("m-new-1", "Remove from Notes…");
const removeSays = await words("remove-person-m-new-1");
await tid("remove-person-m-new-1").getByText("Cancel").click();
const cancelled = (await tid("remove-person-m-new-1").count()) === 0 && (await calls("cloud_revoke_person")).length === 0;
await pick("m-new-1", "Remove from Notes…");
await tid("remove-person-m-new-1-yes").click();
await poll(async () => (await tid("person-m-new-1").count()) === 0);
step(
  "People: signing a device out leaves the person, withdrawing a code leaves them too, and removing a person takes their row away — each asked under the row, the last saying their copies are deleted and nothing in the cloud is",
  bobKept &&
    carolOffers === "Make an owner…|Make a new code…|Withdraw the code…|Remove from Notes…" &&
    withdrawSays.includes("The code stops working") &&
    withoutCode === "Make an owner…|Make a code…|Remove from Notes…" &&
    removeSays.includes("deletes what it keeps of Notes") &&
    removeSays.includes("Nothing in the cloud is deleted") &&
    cancelled &&
    carolKept &&
    (await lastCall("cloud_withdraw_invite")).args.inviteId === "i-new-1" &&
    (await lastCall("cloud_revoke_person")).args.memberId === "m-new-1" &&
    (await tid("invited-list").count()) === 0 &&
    (await tid("person-m-owner").count()) === 1,
  carolOffers,
);

/* 24b″ — roles: an owner makes another owner, and a member again. The role
   is the person's, so it is one line of their menu, asked under the row */
await pick("m-bob", "Make an owner…");
const promoteSays = await words("set-role-m-bob");
await tid("set-role-m-bob-yes").click();
await poll(async () => (await words("person-m-bob")).endsWith("Owner"));
const promoted = await lastCall("cloud_set_role");
const bobAfter = await offers("m-bob");
await pick("m-bob", "Make a member…");
await tid("set-role-m-bob-yes").click();
await poll(async () => (await words("person-m-bob")).endsWith("Member"));
step(
  "People (roles): Make an owner in a member's menu says what an owner can do, then their row says Owner and the menu offers Make a member; making them a member again puts it back",
  promoteSays.includes("invite and remove people") &&
    promoted.args.memberId === "m-bob" &&
    promoted.args.role === "owner" &&
    bobAfter.includes("Make a member…") &&
    !bobAfter.includes("Make an owner…") &&
    (await lastCall("cloud_set_role")).args.role === "member",
  bobAfter,
);

/* 24c — Agents: your own, the workspace's and other people's are three
   lists, one at a time, a line for each agent. The owner adds a bot, ticks
   what it may do — publishing is off until ticked, reading is not a choice —
   and is handed ONE thing, once, on the agent's own page: a short prompt
   that says what Doklin is and carries the command that installs `doklin`
   and the one that logs it in. One button copies it; a look at another page
   does not lose it */
const INSTALL_LINE = "curl -fsSL https://github.com/boat-builder/doklin/releases/latest/download/install-doklin.sh | sh";
await tid("cloud-page-agents").click();
await poll(async () => (await tid("agent-list").count()) === 1);
const agentsTab =
  (await selected("agents")) &&
  (await pane("agents").isVisible()) &&
  !(await pane("people").isVisible()) &&
  (await words("cloud-page-lede")).startsWith("Bots that work in Notes") &&
  (await inHead("agent-open"));
const reviewBot = await words("agent-a-11111111");
const yours = await words("agent-list");
const segments = await words("agents-whose");
await tid("agents-whose-others").click();
await poll(async () => (await tid("agents-of-m-bob").count()) === 1);
const bobsHelper = await words("agents-of-m-bob");
const yoursApart = (await tid("agent-list").count()) === 0 && (await tid("agent-a-11111111").count()) === 0;
await page.screenshot({ path: SHOTS + "cloud-10b-agents-others.png" });
await tid("agent-a-22222222").click();
await poll(async () => (await tid("agent-page").count()) === 1);
const bobsPage = await words("agent-page");
const bobsHelperIsHis =
  !yours.includes("Bob’s helper") &&
  bobsHelper.includes("Read, edit") &&
  bobsHelper.includes("Not used yet") &&
  (await words("agent-lede")).startsWith("Bob") &&
  bobsPage.includes("As an owner you can log it out or remove it.") &&
  !bobsPage.includes("login code is waiting") &&
  (await tid("agent-code").count()) === 0 &&
  (await tid("agent-rename").count()) === 0 &&
  (await tid("agent-scope-edit").count()) === 0 &&
  (await tid("agent-webhook").count()) === 0 &&
  (await tid("agent-remove").count()) === 1 &&
  (await tid("agent-logout-t-bob-box").count()) === 1;
await tid("agent-back").click();
await poll(async () => (await tid("agents-of-m-bob").count()) === 1);
await tid("agents-whose-mine").click();
step(
  "Agents (an owner): three lists, yours first, a line each with what it may do and when it was used; other people's are under whose they are, and one's page lets an owner log it out or remove it and nothing else",
  agentsTab &&
    segments === "Yours1Workspace0Other people’s1" &&
    reviewBot.includes("Review bot") &&
    reviewBot.includes("Read, comment") &&
    reviewBot.includes("Used 2 h ago") &&
    yoursApart &&
    bobsHelperIsHis,
  `${segments} — ${reviewBot} — ${bobsHelper}`,
);

await tid("agent-open").click();
await poll(async () => (await tid("agent-form").count()) === 1);
const newTitle = await words("cloud-page-title");
const boxes = async () => ({
  read: await tid("agent-scope-read").isChecked(),
  comment: await tid("agent-scope-comment").isChecked(),
  edit: await tid("agent-scope-edit").isChecked(),
  publish: await tid("agent-scope-publish").isChecked(),
});
const defaults = await boxes();
const minePicked = (await tid("agent-whose-mine").isChecked()) && !(await tid("agent-whose-workspace").isChecked());
const formSays = await words("agent-form");
const readFixed = await tid("agent-scope-read").isDisabled();
const saveNeedsName = await tid("agent-save").isDisabled();
await tid("agent-name").fill("Grok bot");
await tid("agent-scope-comment").uncheck();
await tid("agent-save").click();
await poll(async () => (await tid("agent-login").count()) === 1);
const addCall = await lastCall("cloud_agent_add");
const prompt = await tid("agent-prompt").textContent();
const promptLines = prompt.split("\n");
const loginCard = await words("agent-login");
const cardButtons = (await tid("agent-login").locator("button").allTextContents()).map((t) => t.trim());
await tid("copy-agent-prompt").click();
const copiedPrompt = await poll(async () => {
  const text = await page.evaluate(() => navigator.clipboard.readText());
  return text.startsWith("Doklin is") ? text : null;
});
const grokPage = (await words("cloud-page-title")) === "Grok bot" && (await words("agent-lede")) === "Your agent · login code waiting";
const grokNowhere = await words("agent-nowhere");
await page.screenshot({ path: SHOTS + "cloud-10b-agents.png" });
// the code is shown once: a look at the People page must not cost it, nor
// one at the list
await tid("cloud-page-people").click();
await poll(async () => await pane("people").isVisible());
const hiddenNotGone = !(await pane("agents").isVisible());
await tid("cloud-page-agents").click();
await poll(async () => (await tid("agent-a-new-1").count()) === 1);
const grokRow = await words("agent-a-new-1");
await tid("agent-a-new-1").click();
await poll(async () => (await tid("agent-login").count()) === 1);
const promptKept = (await tid("agent-prompt").isVisible()) && (await tid("agent-prompt").textContent()) === prompt;
const LOGIN_1 = "doklin login https://notes.example.com dkla-7QK2M-9XVR4-8TBHN-3WGYD";
step(
  "Agents: a new one starts without publishing, reading fixed, and yours unless an owner says otherwise; it ends on its own page, where what is handed over is one short prompt — what Doklin is, install, login, what the address is, that every path starts with its section and that new work goes under My files — copied by one button, shown once, and kept through a look at another page",
  newTitle === "Add an agent" &&
    minePicked &&
    formSays.includes("It sees what you see: Library, your My files, and what is shared with you.") &&
    prompt.includes(
      "Every path starts with its section: `Library/` is what everyone sees, `My files/` is theirs, `Shared with me/` is what others shared with them. Put anything new under `My files/` unless they tell you where it goes, and put a path with a space in quotes.",
    ) &&
    JSON.stringify(defaults) === JSON.stringify({ read: true, comment: true, edit: true, publish: false }) &&
    readFixed &&
    saveNeedsName &&
    addCall.args.name === "Grok bot" &&
    addCall.args.workspace === false &&
    JSON.stringify(addCall.args.scopes) === JSON.stringify(["read", "edit"]) &&
    prompt.startsWith("Doklin is a workspace of Markdown documents.") &&
    promptLines.indexOf(INSTALL_LINE) > 0 &&
    promptLines.indexOf(LOGIN_1) === promptLines.indexOf(INSTALL_LINE) + 1 &&
    prompt.includes("notes.example.com is the workspace's address") &&
    prompt.includes("doklin help agent") &&
    loginCard.includes("Give this to Grok bot") &&
    /on one machine, for (1 h|59 min)\./.test(loginCard) &&
    cardButtons.join("|") === "Copy prompt|Done" &&
    copiedPrompt === prompt &&
    grokPage &&
    grokNowhere.includes("A login code is waiting") &&
    hiddenNotGone &&
    promptKept &&
    grokRow.includes("Read, edit") &&
    grokRow.includes("Login code waiting"),
  LOGIN_1,
);

/* 24d — and afterwards: the code is gone from the screen for good, a new one
   replaces it, a box applies as it is ticked, it takes a new name, one
   machine can be logged out, and removing the agent takes its row */
await tid("agent-login-done").click();
const lineGone = (await tid("agent-login").count()) === 0;
const newBoxes = await boxes();
await tid("agent-scope-publish").check();
const updateCall = await poll(async () => await lastCall("cloud_agent_update"));
await poll(async () => (await boxes()).publish && (await tid("agent-scope-publish").isEnabled()));
await tid("agent-rename").click();
await poll(async () => (await tid("agent-renaming").count()) === 1);
await tid("agent-name").fill("Grok desk");
await tid("agent-save").click();
await poll(async () => (await words("cloud-page-title")) === "Grok desk");
const renameCall = await lastCall("cloud_agent_update");
await tid("agent-back").click();
await poll(async () => (await tid("agent-a-new-1").count()) === 1);
const renamedRow = await words("agent-a-new-1");

await tid("agent-a-11111111").click();
await poll(async () => (await tid("agent-code").count()) === 1);
await tid("agent-code").click();
await poll(async () => (await tid("agent-login").count()) === 1);
const secondPrompt = (await tid("agent-prompt").textContent()).split("\n");
const codeCall = await lastCall("cloud_agent_code");
await tid("agent-login-done").click();
await tid("agent-logout-t-box-1").click();
const logoutSays = await words("agent-logout-asked-t-box-1");
await tid("agent-logout-asked-t-box-1-yes").click();
await poll(async () => (await tid("agent-machine-t-box-1").count()) === 0);
const logoutCall = await lastCall("cloud_agent_revoke_machine");
const reviewBotKept = (await words("agent-nowhere")).startsWith("Nowhere yet.");
await tid("agent-back").click();
await poll(async () => (await tid("agent-a-new-1").count()) === 1);

await tid("agent-a-new-1").click();
await poll(async () => (await tid("agent-remove").count()) === 1);
await tid("agent-remove").click();
const removeAgentSays = await words("agent-asked");
await tid("agent-remove-asked-yes").click();
await poll(async () => (await tid("agent-list").count()) === 1 && (await tid("agent-a-new-1").count()) === 0);
step(
  "Agents: Done takes the prompt off the screen; a new login code is another prompt for the same agent; ticking Publish and a new name each change that alone, and its row says so; logging a machine out leaves the agent, removing the agent leads back to the list without it",
  lineGone &&
    codeCall.args.agentId === "a-11111111" &&
    secondPrompt.includes(INSTALL_LINE) &&
    secondPrompt.includes("doklin login https://notes.example.com dkla-2B4D6-8FHKM-PRTVX-Z3579") &&
    !secondPrompt.join("\n").includes("dkla-7QK2M") &&
    JSON.stringify(newBoxes) === JSON.stringify({ read: true, comment: false, edit: true, publish: false }) &&
    updateCall.args.agentId === "a-new-1" &&
    updateCall.args.name === null &&
    JSON.stringify([...updateCall.args.scopes].sort()) === JSON.stringify(["edit", "publish", "read"]) &&
    renameCall.args.name === "Grok desk" &&
    renameCall.args.scopes === null &&
    renamedRow.includes("Grok desk") &&
    renamedRow.includes("Read, edit, publish") &&
    logoutSays.includes("Its next command from there is refused.") &&
    logoutCall.args.agentId === "a-11111111" &&
    logoutCall.args.tokenId === "t-box-1" &&
    reviewBotKept &&
    removeAgentSays.includes("Remove Grok desk?") &&
    removeAgentSays.includes("What it wrote stays.") &&
    (await lastCall("cloud_agent_remove")).args.agentId === "a-new-1" &&
    (await tid("agent-a-11111111").count()) === 1,
  renamedRow,
);

/* 24e — workspace agents, an owner's: a list of their own. One added is
   nobody's, its prompt says it has no My files and asks where new work goes,
   a new code keeps that prompt, and removing one says it comes off its
   libraries */
await tid("agents-whose-workspace").click();
const botHint = await words("workspace-agents-hint");
const botEmpty = (await tid("workspace-agents-empty").count()) === 1;
await tid("agent-open").click();
await poll(async () => (await tid("agent-form").count()) === 1);
// Added from the workspace's list, it is the workspace's.
const botPicked = await tid("agent-whose-workspace").isChecked();
await tid("agent-name").fill("Ops desk");
await tid("agent-save").click();
await poll(async () => (await tid("agent-login").count()) === 1);
const botAdd = await lastCall("cloud_agent_add");
const botPrompt = await tid("agent-prompt").textContent();
const botNew = await page.evaluate(() => window.__cloud.agents.list.at(-1));
const botLede = await words("agent-lede");
const botHasNoWebhook = (await tid("agent-webhook").count()) === 0;
await tid("agent-login-done").click();
await tid("agent-code").click();
await poll(async () => (await tid("agent-login").count()) === 1);
const botSecondPrompt = await tid("agent-prompt").textContent();
await tid("agent-login-done").click();
await tid("agent-back").click();
await poll(async () => (await tid("workspace-agent-list").count()) === 1);
const botListed = (await tid("workspace-agent-list").locator(`[data-testid="agent-${botNew.id}"]`).count()) === 1 && (await tid("agent-list").count()) === 0;
await tid(`agent-${botNew.id}`).click();
await poll(async () => (await tid("agent-remove").count()) === 1);
await tid("agent-remove").click();
const botRemoveSays = await words("agent-asked");
await tid("agent-remove-asked-yes").click();
await poll(async () => (await tid("workspace-agents-empty").count()) === 1);
step(
  "Workspace agents (an owner): a list of their own; one added is nobody's and listed there, not among yours; its prompt says it is a workspace agent with no My files and asks where new work goes, a new code keeps that; removing it says it comes off its libraries",
  botHint.includes("Bots many people use.") &&
    botHint.includes("no one’s My files") &&
    botEmpty &&
    botPicked &&
    botAdd.args.workspace === true &&
    botAdd.args.name === "Ops desk" &&
    botNew.memberId === null &&
    botLede.startsWith("Workspace agent") &&
    botHasNoWebhook &&
    botPrompt.includes("You are a workspace agent: you belong to nobody.") &&
    botPrompt.includes("You have no `My files/`.") &&
    !botPrompt.includes("the person who gave you this") &&
    botListed &&
    botSecondPrompt.includes("You are a workspace agent") &&
    botRemoveSays.includes("it comes off every library it is on") &&
    (await lastCall("cloud_agent_remove")).args.agentId === botNew.id,
  botHint,
);

/* 25 — the same workspace on a Mac that joined with a code: who is here
   is everybody's to see, and nothing that is an owner's to do is offered —
   not in the Cloud window (no Worker page, no Delete everything) and not on the
   page (no invite door, no menu on anybody). Devices and agents are
   everybody's own: the menu has a door for each, and each page lists this
   person's and nobody else's, with no choice of list */
const MEMBER_CAN = ["work", "people.see", "agents.own", "devices.own"];
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);

/* 24f — an owner who is not the superadmin: this Mac's row is tagged and
   never offered for signing out — that would delete the copy in hand — and
   neither is a device of the superadmin's, which only they sign out. A new
   code may be made for somebody who has never signed in; one for a person
   who has is that person's, or the superadmin's, so none is offered */
const OWNER_CAN = ["work", "people.see", "people.invite", "people.remove", "people.roles", "agents.own", "agents.manage", "devices.own", "pages.manage", "usage.see"];
const peopleBefore = await page.evaluate(() => window.__cloud.people);
const pendingCode = (id, memberId, email) => ({
  id,
  memberId,
  email,
  name: email.split("@")[0],
  createdAt: Date.now() - 3600000,
  expiresAt: Date.now() + 6 * 86400000,
});
const personRow = (id, email, lastSeenAt) => ({
  id,
  email,
  name: email.split("@")[0],
  role: "member",
  createdAt: Date.now() - 86400000,
  lastSeenAt,
  devices: lastSeenAt == null ? 0 : 1,
});
await setCloud({
  people: {
    ...peopleBefore,
    role: "owner",
    can: OWNER_CAN,
    me: "m-bob",
    tokenId: "t-bob-9",
    members: [
      ...peopleBefore.members.map((m) => (m.id === "m-bob" ? { ...m, role: "owner", devices: 1 } : m)),
      personRow("m-dee", "dee@example.com", Date.now() - 7200000),
      personRow("m-eli", "eli@example.com", null),
    ],
    invites: [pendingCode("i-dee", "m-dee", "dee@example.com"), pendingCode("i-eli", "m-eli", "eli@example.com")],
    devices: [
      peopleBefore.devices.find((d) => d.id === "t-this-mac"),
      {
        id: "t-bob-9",
        memberId: "m-bob",
        email: "bob@example.com",
        deviceId: "d-bobs-first-mac",
        deviceName: "Bob\u2019s MacBook",
        createdAt: Date.now() - 86400000,
      },
    ],
  },
});
await openAccess("people");
await poll(async () => (await tid("person-m-eli").count()) === 1);
const bobFirst = (await tid("people-list").locator("li").first().getAttribute("data-testid")) === "person-m-bob";
const asOwner = { ada: await offers("m-owner"), bob: await offers("m-bob"), dee: await offers("m-dee"), eli: await offers("m-eli") };
await tid("cloud-page-devices").click();
await poll(async () => (await tid("device-t-bob-9").count()) === 1);
const hisMac = (await words("device-t-bob-9")).includes("this Mac") && (await tid("device-sign-out-t-bob-9").count()) === 0;
await tid("devices-whose-others").click();
await poll(async () => (await tid("device-t-this-mac").count()) === 1);
step(
  "People (an owner, not the superadmin): you are first; the superadmin's row offers their devices and agents and no role or removal; a new code is offered for somebody who never signed in, not for a person who has; on Devices this Mac is tagged with no Sign out, and the superadmin's has none either",
  bobFirst &&
    asOwner.ada === "See 1 device|See 1 agent" &&
    asOwner.bob === "" &&
    asOwner.dee === "Make an owner…|Withdraw the code…|Remove from Notes…" &&
    asOwner.eli === "Make an owner…|Make a new code…|Withdraw the code…|Remove from Notes…" &&
    hisMac &&
    (await tid("device-sign-out-t-this-mac").count()) === 0,
  JSON.stringify(asOwner),
);
await setCloud({ people: peopleBefore });
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
await setCloud({ can: MEMBER_CAN });
await setStatuses((await page.evaluate(() => window.__cloud.statuses)).map((s) => ({ ...s, can: MEMBER_CAN })));
const people = await page.evaluate(() => window.__cloud.people);
const bobsDevice = (id, deviceId, deviceName) => ({
  id,
  memberId: "m-bob",
  email: "bob@example.com",
  deviceId,
  deviceName,
  createdAt: Date.now() - 86400000,
});
await setCloud({
  people: {
    ...people,
    role: "member",
    me: "m-bob",
    can: MEMBER_CAN,
    tokenId: "t-bob-9",
    members: people.members.map((m) => (m.id === "m-bob" ? { ...m, devices: 2 } : m)),
    invites: [],
    // A member is told of their own devices, and nobody else's.
    devices: [bobsDevice("t-bob-9", "d-this-mac", "Bob\u2019s MacBook"), bobsDevice("t-bob-phone", "d-bob-phone", "Bob\u2019s iPhone")],
  },
});
await tid("sync-status").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
await poll(async () => (await tid("cloud-page-delete").count()) === 0);
const memberPanel =
  (await tid("cloud-page-worker").count()) === 0 &&
  (await tid("cloud-page-usage").count()) === 0 &&
  (await tid("cloud-page-drive").count()) === 0 &&
  (await tid("cloud-page-devices").count()) === 1 &&
  (await tid("disconnect").count()) === 1;
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
await page.locator(".sidebar-header-button").click();
await poll(async () => (await tid("sidebar-menu-people").count()) === 1);
const memberMenu = (await tid("sidebar-menu-agents").count()) === 1 && (await tid("sidebar-menu-devices").count()) === 1;
await tid("sidebar-menu-people").click();
await poll(async () => (await dialog("Cloud").count()) === 1);
await poll(async () => (await tid("people-list").count()) === 1);
const memberLede = await words("cloud-page-lede");
step(
  "People (a member): the menu offers People…, Devices… and Agents…, the window no page that is an owner's; People lists everyone — the superadmin's role said, this person tagged you — with no invite door and no menu on anybody, and no error",
  memberPanel &&
    memberMenu &&
    memberLede.includes("Owners invite people and remove them.") &&
    (await words("person-m-owner")).endsWith("Superadmin") &&
    (await words("person-m-bob")).includes("you") &&
    !(await words("person-m-owner")).includes("you") &&
    (await tid("cloud-page-people").count()) === 1 &&
    (await tid("cloud-page-devices").count()) === 1 &&
    (await tid("cloud-page-agents").count()) === 1 &&
    (await tid("invite-open").count()) === 0 &&
    (await page.locator('[data-testid^="person-more-"]').count()) === 0 &&
    (await dialog("Cloud").locator(".modal-error").count()) === 0,
  memberLede,
);
await page.screenshot({ path: SHOTS + "cloud-11-people-member.png" });

/* 25a — a member's devices: their own, and theirs to add to and sign out.
   This Mac is tagged and has no Sign out; the phone has, and signing it out
   names that one row. No token is shown to a member, anywhere */
await tid("cloud-page-devices").click();
await poll(async () => (await tid("device-list").count()) === 1);
const memberDevices =
  (await tid("device-add").count()) === 1 &&
  (await tid("devices-whose").count()) === 0 &&
  (await words("lose-every-device")).includes("Ada, the superadmin, can make you a new code") &&
  (await words("device-t-bob-9")).includes("this Mac") &&
  (await tid("device-sign-out-t-bob-9").count()) === 0 &&
  (await words("device-t-bob-phone")).includes("Bob\u2019s iPhone");
await tid("device-sign-out-t-bob-phone").click();
const phoneSays = await words("device-asked-t-bob-phone");
await tid("device-asked-t-bob-phone-yes").click();
await poll(async () => (await tid("device-t-bob-phone").count()) === 0);
const phoneRevoked = await lastCall("cloud_revoke_device");
step(
  "Devices (a member): their own devices and nobody's token — Add a device is theirs, this Mac has no Sign out, and signing the phone out names that one sign-in and says its copy goes",
  memberDevices &&
    phoneRevoked.args.tokenId === "t-bob-phone" &&
    phoneSays.includes("deletes what it keeps of Notes") &&
    (await tid("device-t-bob-9").count()) === 1,
);
await page.screenshot({ path: SHOTS + "cloud-11a-devices-member.png" });

/* 25b — a member's agents: their own, and only their own. Bob's helper is
   his to change, log in and remove; the superadmin's Review bot is not shown to
   him at all; and he adds one for himself, which is his from the start */
await tid("cloud-page-agents").click();
await poll(async () => (await tid("agent-list").count()) === 1);
const bobsOwn = await words("agent-a-22222222");
const bobsList = (await tid("agents-whose").count()) === 0 && (await tid("agent-a-11111111").count()) === 0;
await tid("agent-a-22222222").click();
await poll(async () => (await tid("agent-page").count()) === 1);
const hisToKeep =
  (await words("agent-page")).includes("A login code is waiting") &&
  (await tid("agent-code").count()) === 1 &&
  (await tid("agent-rename").count()) === 1 &&
  (await tid("agent-remove").count()) === 1 &&
  (await tid("agent-scope-publish").isEnabled());
await tid("agent-back").click();
await tid("agent-open").click();
await poll(async () => (await tid("agent-form").count()) === 1);
const noChoice = (await tid("agent-whose-workspace").count()) === 0;
await tid("agent-name").fill("Bob’s second");
await tid("agent-save").click();
await poll(async () => (await tid("agent-login").count()) === 1);
const bobsAdd = await lastCall("cloud_agent_add");
const bobsNew = await page.evaluate(() => window.__cloud.agents.list.at(-1));
await tid("agent-login-done").click();
await tid("agent-back").click();
await poll(async () => (await tid("agent-list").count()) === 1);
step(
  "Agents (a member): the page lists this person's own agents — theirs to log in, change and remove — and nobody else's, and no workspace agents; adding one makes it theirs",
  bobsList &&
    hisToKeep &&
    noChoice &&
    bobsAdd.args.name === "Bob’s second" &&
    bobsNew.memberId === "m-bob" &&
    bobsAdd.args.workspace === false &&
    (await tid("agent-list").locator(`[data-testid="agent-${bobsNew.id}"]`).count()) === 1,
  bobsOwn.slice(0, 120),
);
await page.screenshot({ path: SHOTS + "cloud-11b-agents-member.png" });

/* 26 — an owner removes this Mac. The engine deletes the copy and says so;
   the window lets go of the workspace — its tabs close, the sidebar goes, the
   Cloud window shuts — and a notice says what happened, in words that do not
   pretend anything was deleted in the cloud */
await page.keyboard.press("Escape");
await poll(async () => (await dialog("Cloud").count()) === 0);
const removedRoot = await page.evaluate(() => window.__cloud.statuses.at(-1).root);
await setStatuses([]); // the engine forgets the workspace first, then says why
await emit("cloud-removed", { root: removedRoot, name: "Notes", domain: "notes.example.com", deleted: true, at: Date.now() });
await poll(async () => (await tid("access-removed").count()) === 1);
const notice = (await tid("access-removed").textContent()).replace(/\s+/g, " ");
step(
  "access removed: the workspace leaves the window (no sidebar, no sync line, no tabs of its files) and a notice names it, says its copy was deleted from this Mac and that nothing was deleted in the cloud",
  notice.includes("You no longer have access to Notes") &&
    notice.includes("deleted from this Mac") &&
    notice.includes("Nothing was deleted in the cloud") &&
    (await page.locator(".sidebar-header-name").count()) === 0 &&
    (await tid("sync-status").count()) === 0 &&
    (await page.evaluate((root) => !JSON.stringify(localStorage.getItem("doklin:session") ?? "").includes(root), removedRoot)),
  notice.trim(),
);
await settle(300); // the notice fades in
await page.screenshot({ path: SHOTS + "cloud-12-access-removed.png" });
await tid("access-removed-ok").click();
await poll(async () => (await tid("access-removed").count()) === 0);

/* 27 — and from there, with no folder open, the welcome screen has the one
   door somebody with an invite needs */
await poll(async () => (await tid("join-workspace").count()) === 1);
await tid("join-workspace").click();
await poll(async () => (await dialog("Join a workspace").count()) === 1);
step(
  "welcome screen: Join a workspace opens the invite door",
  (await tid("code-input").count()) === 1 && (await tid("redeem-button").count()) === 1,
);

/* 28 — the same removal, heard before the window was up: the app starts on a
   saved session that points at a folder already deleted, with no event left
   to hear. It asks what left since launch, lets go of that workspace — no
   ghost tab for a file that is gone — and says what happened, once */
await page.goto(page.url().replace(/\?.*$/, "") + "?removed-at-launch");
await poll(async () => (await tid("access-removed").count()) === 1);
await settle(300);
const lateNotice = (await tid("access-removed").textContent()).replace(/\s+/g, " ");
step(
  "access removed (before the window was listening): the list answers what the event could not — the notice shows once, the dead folder's tab and saved session are gone",
  lateNotice.includes("You no longer have access to Notes") &&
    (await tid("access-removed").count()) === 1 &&
    (await page.locator(".sidebar-header-name").count()) === 0 &&
    (await page.locator(".tab").count()) === 0 &&
    (await tid("join-workspace").count()) === 1 &&
    (await page.evaluate(() => !(localStorage.getItem("doklin:session") ?? "").includes("/Users/me/Doklin/Notes"))),
  lateNotice.trim(),
);
await tid("access-removed-ok").click();
await settle(400);
step(
  "…and it is not shown again by the list being read a second time",
  (await tid("access-removed").count()) === 0,
);

step("nothing in the whole walk threw", pageErrors.length === 0, pageErrors.join(" | "));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length === 0 ? 0 : 1);
