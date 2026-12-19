// Drives the Cloud window's Drive storage page in Chromium (cloud.html boots
// <App/> over an IPC stub; its `__cloud.drive` scripts the Drive's answers):
// the storage view's three cards for the superadmin, a failed read and Try
// again, the limits (only what changed is sent, in whole bytes; the worker's
// sentence on a refusal), the bucket lock's prompt, the links to and from
// Cloudflare usage, the wipe's sentence about a lock, the teardown's words
// when a lock held Drive files, the update's sentence on a worker from before
// the Drive, and no page for a member. Light and dark.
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

const versionTs = readFileSync(new URL("../cloud-worker/src/version.ts", import.meta.url), "utf8");
const WORKER_VERSION = Number(versionTs.match(/^export const WORKER_VERSION = (\d+);$/m)[1]);
// How long a deleted file is kept, from its one source.
const layoutTs = readFileSync(new URL("../cloud-worker/src/layout.ts", import.meta.url), "utf8");
const KEPT_DAYS = Number(layoutTs.match(/^export const DELETED_KEPT_MS = (\d+) \* 24 \* 60 \* 60 \* 1000;$/m)[1]);

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

const PORT = process.env.PORT ?? "1420";
await page.goto(`http://localhost:${PORT}/verify-harness/cloud.html`);
await page.evaluate((v) => {
  window.__cloud.workerVersion = v;
}, WORKER_VERSION);

const tid = (id) => page.locator(`[data-testid="${id}"]`);
const dialog = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`);
const calls = (cmd) => page.evaluate((c) => window.__cloud.calls.filter((x) => x.cmd === c), cmd);
const setStatuses = (statuses) => page.evaluate((s) => window.__setStatuses(s), statuses);
const setDrive = (drive) => page.evaluate((d) => (window.__cloud.drive = d), drive);
// As it reads on the screen, on one line.
const text = async (id) => (await tid(id).innerText()).replace(/\s+/g, " ").trim();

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

const GB = 1e9;
const STORAGE = {
  used: 46.1 * GB,
  capBytes: 100 * GB,
  states: { current: 28.1 * GB, older: 11.3 * GB, deleted: 3.2 * GB },
  sections: [
    { space: "", kind: "library", name: "Library", bytes: 24.8 * GB, files: 1204 },
    { space: "s-brand", kind: "team", name: "Brand", bytes: 9.6 * GB, files: 312 },
    { space: "s-film", kind: "team", name: "Film and sound for the launch", bytes: 420e6, files: 1 },
  ],
  myFiles: { bytes: 7.8 * GB, files: 96 },
  hidden: { bytes: 3.5 * GB },
  people: [
    { id: "m-owner", bytes: 30.2 * GB },
    { id: "a-helper", bytes: 12.4 * GB },
  ],
};
const drive = (over = {}) => ({
  state: { state: "ready", limits: { maxFileBytes: 10 * GB, capBytes: 100 * GB, partBytes: 50e6 } },
  storage: STORAGE,
  limitsRefusal: null,
  ...over,
});

const openPanel = async () => {
  await page.locator(".settings-fab").click();
  await tid("settings-cloud").click();
  await poll(async () => (await dialog("Cloud").count()) === 1);
};
const closePanel = async () => {
  await page.locator(".cloud-modal .modal-close").click();
  await poll(async () => (await page.locator(".cloud-modal").count()) === 0);
};
/** One of the window's pages, from its rail. */
const toPage = async (name) => {
  await tid(`cloud-page-${name}`).click();
  await poll(async () => (await tid(`cloud-page-${name}`).getAttribute("aria-current")) === "page");
};
let tall = false;
const shot = async (name) => {
  // The whole page, not what its scroll shows.
  if (!tall) {
    await page.addStyleTag({
      content:
        ".modal.cloud-window{height:auto !important}.cloud-page-scroll{overflow:visible !important}.modal-overlay{position:absolute !important;height:auto !important;min-height:100% !important;align-items:flex-start !important}",
    });
    tall = true;
  }
  await page.locator(".cloud-modal").screenshot({ path: SHOTS + name });
};

await poll(async () => (await page.locator(".milkdown .ProseMirror").count()) === 1);

/* 1 — a worker from before the Drive: the page says to update it, and reads nothing */
await setDrive(drive({ state: { state: "needs-worker" } }));
await setStatuses([status()]);
await poll(async () => (await tid("sync-status").count()) === 1);
await openPanel();
await toPage("drive");
await poll(async () => (await tid("drive-cloud-none").count()) === 1);
step(
  "a worker from before the Drive: Drive storage says to update it on the Worker page, and reads nothing",
  (await text("drive-cloud-none")).includes("Update it on the Worker page") &&
    (await tid("drive-cloud").count()) === 0 &&
    (await calls("cloud_drive_storage")).length === 0,
  await text("drive-cloud-none"),
);
await closePanel();

/* 2 — a member: no Drive storage page, and the storage view is never asked for */
await setDrive(drive());
await setStatuses([status({ can: ["work", "people.see", "devices.own"] })]);
await openPanel();
await settle(400);
step(
  "a member: no Drive storage page, no read of the storage view",
  (await tid("cloud-page-drive").count()) === 0 && (await tid("drive-cloud").count()) === 0 && (await calls("cloud_drive_storage")).length === 0,
);
await closePanel();

/* 3 — the superadmin: the read fails, says so, and Try again reads it */
await setDrive(drive({ storage: "Couldn’t reach notes.example.com." }));
await setStatuses([status()]);
await openPanel();
await toPage("drive");
await poll(async () => (await tid("drive-cloud-failed").count()) === 1);
const failed = await text("drive-cloud-failed");
await setDrive(drive());
await tid("drive-cloud-retry").click();
await poll(async () => (await tid("drive-cloud-used").count()) === 1);
step("a failed read says its sentence; Try again reads the storage view", failed.includes("Couldn’t reach notes.example.com.") && failed.includes("Try again"), failed);

/* 4 — the storage view */
const used = await text("drive-cloud-used");
const bar = await tid("drive-cloud-bar").getAttribute("aria-label");
const sections = await text("drive-cloud-sections");
const hidden = await text("drive-cloud-hidden");
const people = await text("drive-cloud-people");
step(
  "used: the number over the limit, the bar's parts said aloud, every version kept",
  used.startsWith("46.1 GB of 100 GB used") &&
    bar.startsWith("28.1 GB current versions, 11.3 GB older versions, 3.2 GB recently deleted") &&
    used.includes("Current versions 28.1 GB") &&
    used.includes(`Every version is kept. Deleted files leave on their own after ${KEPT_DAYS} days.`),
  `${used} | ${bar}`,
);
step(
  "by section: names, counts with separators, Everyone’s My files, the hidden libraries as one line with no count",
  sections.includes("Library 1,204 files 24.8 GB") &&
    sections.includes("Brand 312 files 9.6 GB") &&
    sections.includes("1 file 420 MB") &&
    sections.includes("Everyone’s My files 96 files 7.8 GB") &&
    hidden === "Other private libraries 3.5 GB" &&
    sections.includes("Private libraries you are not in are one line, with no names."),
  sections,
);
step(
  "by who uploaded: people and agents by name",
  people.includes("30.2 GB") && people.includes("Helper, your agent 12.4 GB") && !people.includes("m-owner"),
  people,
);
// StrictMode mounts twice, so the count is not one; it must not grow.
const reads = (await calls("cloud_drive_storage")).length;
await settle(1500);
step("the storage view is read with the page, never by a timer", reads >= 1 && (await calls("cloud_drive_storage")).length === reads, String(reads));
await shot("thedrive-cloud-01-light.png");

/* 5 — limits: Save is off until something changes; only that is sent, in bytes */
const saveOff = await tid("drive-limits-save").isDisabled();
const prefilled = `${await tid("drive-limit-cap").inputValue()}|${await tid("drive-limit-max-file").inputValue()}`;
await tid("drive-limit-cap").fill("250.5");
await poll(async () => await tid("drive-limits-save").isEnabled());
await tid("drive-limits-save").click();
await poll(async () => (await text("drive-limits-saved")) === "Limits saved.");
const sent = (await calls("cloud_drive_set_limits")).at(-1).args;
step(
  "limits: prefilled in GB, Save off while unchanged, only the changed limit sent in whole bytes, the line over the bar follows",
  saveOff &&
    prefilled === "100|10" &&
    sent.capBytes === 250_500_000_000 &&
    sent.maxFileBytes === null &&
    (await tid("drive-limits-save").isDisabled()) &&
    (await text("drive-cloud-used")).startsWith("46.1 GB of 250.5 GB used"),
  JSON.stringify(sent),
);

/* 6 — a limit outside its bounds: the worker's sentence, nothing changed */
const REFUSAL = "The largest file the Drive takes is set between 50 MB and 500 GB.";
await page.evaluate((error) => {
  window.__cloud.drive.limitsRefusal = { status: 400, code: "", error, body: {} };
}, REFUSAL);
await tid("drive-limit-max-file").fill("900");
await tid("drive-limits-save").click();
await poll(async () => (await tid("drive-limits-error").count()) === 1);
step(
  "limits refused: the worker's sentence under the card, Save still offered",
  (await text("drive-limits-error")) === REFUSAL && (await tid("drive-limits-save").isEnabled()),
  await text("drive-limits-error"),
);
await tid("drive-limit-max-file").fill("ten");
await tid("drive-limits-save").click();
await settle();
step(
  "limits: what is not a number is said, and not sent",
  (await text("drive-limits-error")).startsWith("Type each limit as a number of GB") && (await calls("cloud_drive_set_limits")).length === 2,
  String((await calls("cloud_drive_set_limits")).length),
);
await shot("thedrive-cloud-02-limits-error.png");
await tid("drive-limit-max-file").fill("10");

/* 7 — dark */
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
await settle(300);
await shot("thedrive-cloud-03-dark.png");
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

/* 8 — Lock the bucket → Show me how: the prompt, copied, and back */
const lock = await text("drive-cloud-lock");
await tid("drive-lock-show").click();
await poll(async () => (await tid("drive-lock-step").count()) === 1);
const lockPrompt = await tid("lock-prompt").textContent();
await tid("lock-copy").click();
await poll(async () => (await tid("lock-copy").textContent()).includes("Copied"));
const clip = await page.evaluate(() => navigator.clipboard.readText());
await shot("thedrive-cloud-04-lock.png");
await tid("lock-back").click();
await poll(async () => (await tid("drive-cloud-lock").count()) === 1);
step(
  "lock: recommended, Show me how hands over the prompt for this workspace's bucket, Copy prompt copies it, Back returns",
  lock.includes("Lock the bucket Recommended") &&
    lock.includes("A lock stops anything outside Doklin from deleting stored files. Tearing the workspace down asks you to lift it first.") &&
    lockPrompt.includes(`r2 bucket lock add doklin-notes-example-com doklin-drive drive/ --retention-days ${KEPT_DAYS}`) &&
    clip === lockPrompt,
);

/* 8b — Drive storage and Cloudflare usage lead to each other */
// A month of Cloudflare's counts, small: what the usage page draws its Files part from.
await page.evaluate(() => {
  const now = Date.now();
  const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
  const pair = (n) => ({ domain: n, account: n });
  const days = [2, 1, 0].map((i) => ({
    day: ymd(now - i * 86_400_000),
    requests: pair(1800),
    cutOff: 0,
    cpuMedian: 2,
    cpuSlowest: 18,
    rowsRead: pair(26000),
    rowsWritten: pair(1200),
  }));
  window.__cloud.usage_ = {
    error: null,
    answer: {
      plan: "free",
      at: now,
      days,
      database: pair(7467008),
      bucket: pair(86217994),
      objects: 2708,
      month: `${ymd(now).slice(0, 7)}-01`,
      classA: pair(11264),
      classB: pair(57730),
      allowances: {
        requests: { amount: 100_000, per: "day" },
        rowsRead: { amount: 5_000_000, per: "day" },
        rowsWritten: { amount: 100_000, per: "day" },
        database: 500e6,
        databases: 5e9,
        bucket: 10e9,
        classA: 1_000_000,
        classB: 10_000_000,
        cpuMs: 10,
      },
    },
  };
});
await tid("drive-to-usage").click();
await poll(async () => (await tid("cloud-page-usage").getAttribute("aria-current")) === "page");
await poll(async () => (await tid("usage-to-drive").count()) === 1);
await tid("usage-to-drive").click();
await poll(async () => (await tid("cloud-page-drive").getAttribute("aria-current")) === "page");
step(
  "Drive storage links to Cloudflare usage, and Cloudflare usage back to it, in the same window",
  (await tid("drive-cloud").isVisible()) && (await tid("cloud-page-title").textContent()) === "Drive storage",
);

/* 9 — Delete everything: the lock's sentence, always; a lock that held files
       changes what the teardown says */
await toPage("delete");
await poll(async () => (await tid("wipe-button").count()) === 1);
const lockNote = await text("wipe-lock-note");
await shot("thedrive-cloud-05-wipe.png");
await page.evaluate(() => (window.__cloud.wipeResult = { purged: 1240, driveKept: 3 }));
await tid("wipe-confirm-input").fill("notes.example.com");
await tid("wipe-button").click();
await poll(async () => (await tid("wipe-done").count()) === 1);
const done = await text("wipe-done");
const teardown = await tid("teardown-prompt").textContent();
step(
  "wipe: always says what a lock keeps; with files kept the card says the bucket is not empty and why, and the prompt lifts the lock",
  lockNote === `If the bucket has a lock on Drive files, files younger than ${KEPT_DAYS} days stay in it until the lock lets go.` &&
    done.includes("Erased 1,240 objects — 3 Drive files stay in the bucket") &&
    done.includes("A bucket lock holds them. The prompt below lifts the lock, and the bucket empties itself within two days.") &&
    !done.includes("is empty") &&
    teardown.includes("The bucket is not empty yet: a lock held 3 Drive files"),
  done,
);
await shot("thedrive-cloud-06-teardown-kept.png");

await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} steps passed`);
process.exit(bad.length === 0 ? 0 : 1);
