// Unit tests for what the Cloud window's People, Devices and Agents pages
// say and offer (src/accessPage.ts). The cases are access-fixture.json's,
// which the iPhone's port answers too (AccessTests.swift). Run:
//
//   node verify-harness/access.test.mjs
//
// (Compiles the module through vite, as webhooks.test.mjs does.)
import { build } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = await build({
  // The app's own: src/cloud.ts takes the worker's version from it.
  configFile: path.join(repoRoot, "vite.config.ts"),
  logLevel: "warn",
  build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, "src/accessPage.ts"), formats: ["es"], fileName: "m" } },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const page = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
const cases = readFileSync(path.join(repoRoot, "verify-harness/access-fixture.json"), "utf8");
// A day is said as this machine's language writes it.
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: new Date(ms).getFullYear() === new Date(JSON.parse(cases).now).getFullYear() ? undefined : "numeric" });
const fx = JSON.parse(cases.replace(/\{(\d+)\}/g, (_, ms) => day(Number(ms))));

let checked = 0;
const same = (actual, expected, what) => {
  assert.deepStrictEqual(actual, expected, what);
  checked += 1;
};
const { now, name, domain, words } = fx;
const ids = (list) => list.map((x) => x.id);

/* ---------- What never changes ---------- */
for (const [what, said] of Object.entries({
  peopleLede: page.peopleLede(name),
  devicesLede: page.devicesLede(name),
  agentsLede: page.agentsLede(name),
  whose: page.WHOSE,
  roles: page.ROLES,
  roleText: { owner: page.roleText("owner"), member: page.roleText("member") },
  removePerson: { owner: page.removePersonText(name, "owner"), member: page.removePersonText(name, "member") },
  withdraw: page.WITHDRAW_TEXT,
  signOut: page.signOutText(name),
  scopes: page.SCOPES,
  usualScopes: page.DEFAULT_SCOPES,
  scopesText: page.SCOPES_TEXT,
  whoseAgent: page.WHOSE_AGENT,
  workspaceText: page.WORKSPACE_TEXT,
  othersText: page.OTHERS_TEXT,
  noAgents: page.NO_AGENTS_TEXT,
  logOut: page.LOG_OUT_TEXT,
}))
  same(said, words[what], what);
same(page.removePersonText(name, "superadmin"), words.removePerson.member, "nobody's codes go but an owner's");

/* ---------- People, and whose the devices are ---------- */
for (const c of fx.people) {
  const { here, invited } = page.rosterOf(c.people);
  same({ here: ids(here), invited: ids(invited) }, c.roster, `who is here, to ${c.about}`);
  for (const row of c.rows) {
    const person = c.people.members.find((m) => m.id === row.id);
    same(page.personLine(c.people, person, now), row.line, `${row.id}'s row, to ${c.about}`);
    same(page.personActions(c.people, person), row.can, `what can be done to ${row.id} by ${c.about}`);
    same(page.signsOut(c.people, person), row.signsOut, `${row.id}'s devices, signed out by ${c.about}`);
  }
  same(
    page.byPerson(c.people, c.people.devices).map((g) => ({ person: g.person.id, things: ids(g.things) })),
    c.others,
    `other people's devices, to ${c.about}`,
  );
  same(page.loseEveryDevice(c.people, domain), c.lost, `losing every device, to ${c.about}`);
}
for (const c of fx.inviteNotes) {
  const { people } = fx.people.find((v) => v.about === c.viewer);
  same(page.inviteNote(people, name, c.email), { may: c.may, text: c.text }, `${c.viewer} inviting ${JSON.stringify(c.email)}`);
}

/* ---------- Devices ---------- */
for (const c of fx.devices) same({ name: page.deviceName(c), kind: page.deviceKind(c) }, { name: c.name, kind: c.kind }, `a device called ${JSON.stringify(c.deviceName)}`);
for (const c of fx.added) same(page.deviceLine(c, now), c.line, c.line);

/* ---------- Agents ---------- */
const { people } = fx.people[0];
for (const c of fx.agents) {
  same(page.scopeWords(c.agent), c.scopes, `what it may do: ${c.about}`);
  same(page.agentStanding(c.agent, now), c.standing, `how it stands: ${c.about}`);
  same(page.agentLede(c.agent, people, now), c.lede, `under its name: ${c.about}`);
  same(page.nowhereText(c.agent, now), c.nowhere, `logged in nowhere: ${c.about}`);
  same(page.waitingText(c.agent, now), c.waiting, `a code waiting: ${c.about}`);
  same(page.removeAgentText(c.agent), c.remove, `removing it: ${c.about}`);
  same(page.othersAgentText(c.agent, people), c.others, `somebody else's: ${c.about}`);
}
same(page.agentLede(fx.agents[5].agent, null, now), "Somebody’s agent · used 3 h ago", "whose it is, before the people are known");

console.log(`access.test.mjs: ${checked} checks passed`);
