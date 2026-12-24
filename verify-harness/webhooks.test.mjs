// Unit tests for the agents Doklin calls: what the comments show of a
// person's own (src/docAgents.ts, and src/atList.ts and src/commentWords.ts
// with agents to tag), and what their webhook's page says
// (src/webhookPage.ts). The cases are webhooks-fixture.json's, which the
// iPhone's port answers too (WebhooksTests.swift). Run:
//
//   node verify-harness/webhooks.test.mjs
//
// (Compiles the modules through vite, as integrations.test.mjs does.)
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
const [agents, list, words, page, cloud] = await Promise.all(
  ["src/docAgents.ts", "src/atList.ts", "src/commentWords.ts", "src/webhookPage.ts", "src/cloud.ts"].map(load),
);
const fx = JSON.parse(readFileSync(path.join(repoRoot, "verify-harness/webhooks-fixture.json"), "utf8"));

let checked = 0;
const same = (actual, expected, what) => {
  assert.deepStrictEqual(actual, expected, what);
  checked += 1;
};
const ids = (people) => people.map((p) => p.id);

/* ---------- In the comments ---------- */
for (const c of fx.callable) {
  same(ids(agents.callable(c.directory)), c.callable, `who can be called: ${c.about}`);
  same(ids(agents.agentsOf(c.directory)), c.agents, `who is an agent: ${c.about}`);
}
for (const c of fx.taggable) same(ids(agents.taggable(fx.agents, c.records)), c.out, `taggable: ${c.about}`);
for (const c of fx.comments) {
  const own = agents.taggable(fx.agents, c.records);
  same(agents.agentsIn(c.body, c.records, fx.people, own), c.tags, `tags: ${c.about}`);
  same(words.wordsParts(c.body, { records: c.records, list: fx.people, agents: own }, null), c.parts, `drawn: ${c.about}`);
}
for (const c of fx.rows) {
  const rows = list.atRows(c.query, { people: fx.people, readers: null, agents: fx.agents }, { year: 2026, month: 12, day: 2 });
  same(
    rows.filter((r) => r.kind !== "date").map((r) => (r.kind === "agent" ? { agent: r.agent.id } : { person: r.person.id })),
    c.rows,
    `the list for ${JSON.stringify(c.query)}`,
  );
}
same(list.AT_GROUP.agent, "Your agents", "what their group is called");
same(
  list.atRows("re", { people: fx.people, readers: null }, { year: 2026, month: 12, day: 2 }).some((r) => r.kind === "agent"),
  false,
  "a note's text is offered no agent",
);
for (const c of fx.byAgent) same(agents.byAgent(c.author, fx.agents, fx.people), c.is, `an agent wrote it: ${JSON.stringify(c.author)}`);
same(agents.byAgent("Bo Li", [...fx.agents, { id: "a-3", name: "Bo Li", gone: false }], fx.people), false, "a person's name is a person's");
for (const c of fx.reach) same(agents.reachOf(c.phase), c.reach, `reach: ${c.phase}`);
for (const c of fx.lines) same(agents.tagLines("t-1", c.comments, c.index, c.tags, fx.agents, c.reach), c.lines, `under a tag: ${c.about}`);
for (const c of fx.asks) same([agents.askAgainIn(c.tags), agents.unsettled(c.tags)], [c.again, c.unsettled], `asked again: ${c.about}`);

/* ---------- The page ---------- */
for (const c of fx.webhooks) {
  same(page.rowLine(c.webhook), c.row, `row: ${c.about}`);
  if (c.webhook === null) continue;
  same(page.badgeOf(c.webhook), c.badge, `badge: ${c.about}`);
  const now = c.webhook.failingAt ?? 1;
  const since = cloud.whenAt(now, now);
  const trouble = c.trouble && { ...c.trouble, text: c.trouble.text.replace("{since}", since) };
  same(page.troubleOf("Research bot", { webhook: c.webhook, waiting: c.waiting }, now), trouble, `trouble: ${c.about}`);
}
for (const c of fx.others) same(page.rowLine(c.webhook), c.row, `somebody else's: ${c.webhook.service}`);
for (const c of fx.folders) same(page.lastKind(c.folder), c.last, `the last box: ${JSON.stringify(c.folder)}`);
for (const c of fx.added) same(page.addedLine(c.n), c.line, `added: ${c.n}`);
for (const c of fx.most) same(page.mostChoices(c.most), c.choices, `how many a day: ${c.most}`);
for (const c of fx.setups) {
  same([page.serviceLabel(c.setup), page.readyTitle(c.setup), page.pasteTitle(c.setup)], [c.label, c.ready, c.paste], `setting up: ${c.setup.id}`);
}
for (const c of fx.calls) {
  const said = page.callWords(c.call, { note: c.note, folder: c.folder }, c.call.at);
  same([said.title, said.tone], [c.title, c.tone], `call: ${c.title}`);
  same(said.state, `${c.state} · ${cloud.whenAt(c.call.at, c.call.at)}`, `its state: ${c.title}`);
}
{
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
  const old = page.callWords({ ...fx.calls[0].call, at: at(2026, 12, 3, 9, 0) }, { note: null, folder: null }, at(2026, 12, 24, 9, 0));
  same(/ · on /.test(old.state), false, "a day alone after the dot");
}

console.log(`webhooks.test.mjs: ${checked} checks passed`);
