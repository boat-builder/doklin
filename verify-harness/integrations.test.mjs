// Unit tests for what the Integrations pages say and work out
// (src/integrationsPage.ts, src/cloudFolders.ts): a service's own words,
// addresses and logo, how far a connection has come and what it says when it
// stopped, when it is checked and for which folders there, the recent
// meetings' words, where a folder is and who opens it, the folders offered
// and found, and when something was. The cases are
// integrations-fixture.json's, which the iPhone's port answers too
// (IntegrationsTests.swift). Run:
//
//   node verify-harness/integrations.test.mjs
//
// (Compiles the modules through vite, as people.test.mjs does.)
import { build } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
async function load(rel) {
  const out = await build({
    // The app's own: src/cloud.ts takes the worker's version from it.
    configFile: path.join(repoRoot, "vite.config.ts"),
    logLevel: "warn",
    build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, rel), formats: ["es"], fileName: "m" } },
  });
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
  return import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
}
const [page, places, times] = await Promise.all(["src/integrationsPage.ts", "src/cloudFolders.ts", "src/cloud.ts"].map(load));
const fx = JSON.parse(readFileSync(path.join(repoRoot, "verify-harness/integrations-fixture.json"), "utf8"));

let checked = 0;
const same = (actual, expected, what) => {
  assert.deepStrictEqual(actual, expected, what);
  checked += 1;
};

const { fireflies } = page.SERVICES;
same(Object.values(page.SERVICES), fx.services, "each service's own words and addresses");
{
  const mark = (at) => readFileSync(path.join(repoRoot, at), "utf8");
  for (const { id } of fx.services) same(mark(`ios/Doklin/Assets.xcassets/${id}.imageset/${id}.svg`), mark(`src/assets/integrations/${id}.svg`), `${id}: one logo on every app`);
}
for (const { about, connection, stage, badge, trouble } of fx.stages) {
  same(page.stageOf(connection), stage, `stage: ${about}`);
  same(page.badgeOf(connection), badge, `badge: ${about}`);
  if (connection) same(page.troubleWords(page.serviceOf(connection), connection), trouble, `trouble: ${about}`);
}
for (const { service, how, story, steps, leave, first, none, onlyHint, made } of fx.words) {
  const one = page.SERVICES[service];
  same(page.serviceStory(one, fx.workspace), story, `${service}: its story`);
  same(page.stepsLine(one), steps, `${service}: its steps`);
  same(page.leaveWords(one, { how }, fx.workspace), leave, `${service}: disconnecting it`);
  same(page.firstWay(one), first, `${service}: the way offered first`);
  same(page.noneWords(one, { how }), none, `${service}: nothing yet, by ${how}`);
  if (onlyHint) same(page.onlyHint(one, { how }), onlyHint, `${service}: its folders, by ${how}`);
  if (made) same(page.madeWords(one, { how, heardAt: null }), made, `${service}: the webhook its key made`);
}
same(page.EVERY_CHOICES, fx.every, "how often");
for (const { minutes, words } of fx.checks) {
  const now = Date.now();
  same(page.checkedWords({ checks: { every: 180, last: null, next: minutes === null ? null : now + minutes * 60_000 } }, now), words, `a check in ${minutes} minutes`);
}
for (const { there, only, words, choices } of fx.only) {
  same(page.onlyWords(only), words, `folders there: ${words}`);
  same(page.onlyChoices(there, only).map((one) => one.name), choices, `folders there to choose from, with ${words}`);
}
{
  const chosen = (n) => Array.from({ length: n }, (_, i) => ({ id: `fol_${i}`, name: `Folder ${i}` }));
  same([page.onlyFull(chosen(fx.onlyFull.at - 1)), page.onlyFull(chosen(fx.onlyFull.at)), page.ONLY_FULL], [false, true, fx.onlyFull.words], "the most folders there");
}
for (const { about, before, after, unanswered } of fx.answers) same(page.unanswered(before, after), unanswered, `Check now: ${about}`);
for (const { item, words } of fx.items) same(page.itemWords(item), words, `item ${JSON.stringify(item)}`);
for (const { account, line } of fx.accounts) same(page.accountLine(fireflies, { account }), line, `account ${JSON.stringify(account)}`);

const cloud = { name: fx.workspace, meId: fx.me, spaces: fx.spaces };
for (const { path: at, folder, icon, who } of fx.places) {
  same(places.folderAt(cloud, at), folder, `the section of ${at}`);
  same(places.folderIcon(cloud, at), icon, `the icon of ${at}`);
  same(places.whoOpens(cloud, at), who, `who opens ${at}`);
  if (folder) same(places.pathOfFolder(cloud, folder), at, `${at} and back`);
}
same(places.pathOfFolder(cloud, { space: "s-gone", dir: "x" }), null, "a section that is not here");
for (const { typed, folders, out: expected } of fx.choices) {
  same(places.folderChoices(cloud, folders, fireflies.folder, typed), expected, `folders for ${JSON.stringify(typed)}`);
}

/* ---------- The rail ---------- */
{
  const newer = { ...fx.stages.find((s) => s.about === "connected").connection, service: "from-a-newer-doklin", trouble: "key" };
  same(page.railBadge({ connections: [newer], others: [] }), { fix: false, connected: 0 }, "one only a newer Doklin knows");
  const [half, whole, stopped] = ["a key", "connected", "the key stopped"].map((about) => fx.stages.find((s) => s.about === about).connection);
  same(page.railBadge(null), { fix: false, connected: 0 }, "nothing known");
  same(page.railBadge({ connections: [half], others: [] }), { fix: false, connected: 0 }, "one half made is not counted, and nothing is broken");
  same(page.railBadge({ connections: [whole], others: [] }), { fix: false, connected: 1 }, "one connected");
  same(page.railBadge({ connections: [stopped], others: [] }), { fix: true, connected: 1 }, "one to put right");
}

/* ---------- When ---------- */
{
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
  const now = at(2027, 1, 2, 9, 0);
  const plain = (s) => s.replace(/\d{1,2}[:.]\d\d.*$/, "TIME");
  same(plain(times.whenAt(at(2027, 1, 2, 0, 5), now)), "today at TIME", "today, from its first minutes");
  same(plain(times.whenAt(at(2027, 1, 1, 23, 59), now)), "yesterday at TIME", "yesterday, across a year's end");
  same(
    plain(page.checkedWords({ checks: { every: 180, last: at(2027, 1, 2, 8, 0), next: at(2027, 1, 2, 11, 0) } }, now)),
    "Last checked today at TIME",
    "checked, and when next",
  );
  same(page.checkedWords({ checks: { every: 180, last: at(2027, 1, 2, 8, 0), next: at(2027, 1, 2, 11, 0) } }, now).endsWith(". The next check is in about 2 hours."), true, "and when next");
  same(times.whenAt(at(2026, 12, 31, 12, 0), now).includes("2026"), true, "a day of another year says which");
  same(plain(times.whenRow(at(2027, 1, 2, 8, 0), now)), "Today TIME", "the same at a row's end");
  same(times.whenRow(at(2026, 12, 31, 12, 0), now).startsWith("on"), false, "a day alone at a row's end");
}

console.log(`${checked} checks passed`);
