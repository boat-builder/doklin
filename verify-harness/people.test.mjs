// Unit tests for the people a document mentions (src/docPeople.ts) and the
// dates the `@` list offers (src/docDates.ts): the name a record is filed
// under, finding mentions in text, what a save writes, the records a
// sidecar holds with its comments' mentions, the list's order and what a
// pick tells the author; and which words are a date. Of the cases of
// people-fixture.json, the iPhone's port answers `fold`, `find` and
// `sidecar` too. Run:
//
//   node verify-harness/people.test.mjs
//
// (Compiles the modules through vite, as doclinks.test.mjs does.)
import { build } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
async function load(rel) {
  const out = await build({
    configFile: false,
    logLevel: "warn",
    build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, rel), formats: ["es"], fileName: "m" } },
  });
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
  return import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
}

const dp = await load("src/docPeople.ts");
const dd = await load("src/docDates.ts");
const dl = await load("src/docLinks.ts");
const fx = JSON.parse(readFileSync(path.join(repoRoot, "verify-harness/people-fixture.json"), "utf8"));

let checked = 0;
const same = (actual, expected, what) => {
  assert.deepStrictEqual(actual, expected, what);
  checked += 1;
};

/* ---------- The fixture's cases (the iPhone's port answers all but `save`) ---------- */
for (const c of fx.fold) same(dp.foldName(c.name), c.folded, `fold ${JSON.stringify(c.name)}`);
for (const c of fx.find) same(dp.mentionsIn(c.text, c.names), c.found, `find: ${c.about}`);
for (const c of fx.save) {
  const saved = dp.peopleToSave(c.mentions, c.records, fx.people);
  same(saved.names, c.names, `save, names: ${c.about}`);
  same(saved.records, c.out, `save, records: ${c.about}`);
}
for (const c of fx.sidecar) same(dp.peopleForSidecar(c.note, c.bodies, c.records, fx.people), c.out, `sidecar: ${c.about}`);

/* ---------- Said again by hand, so the fixture is not its own judge ---------- */
{
  const said = (text, names) => dp.mentionsIn(text, names).map((f) => text.slice(f.at, f.end));
  same(said("Hi @Maya Chen, and maya@chen.io", ["maya chen", "chen"]), ["@Maya Chen"], "a mention, and an address that is none");
  same(said("@maya", ["maya chen"]), [], "half a name is no mention");
  same(said("(@Bo)", ["bo"]), ["@Bo"], "between brackets");
  same(dp.foldName("  ÉMILE   Zola "), "émile zola", "trimmed, one space, lower case");

  const people = [
    { id: "m-1", name: "Maya Chen", gone: false },
    { id: "m-2", name: "maya chen", gone: true },
    { id: "m-3", name: "Sam Lee", gone: false },
    { id: "m-4", name: "sam  lee", gone: false },
  ];
  same([...dp.uniqueNames(people).keys()], ["maya chen"], "a name one person has now; somebody removed is not counted, two of a name are neither");
  same(dp.peopleToSave([{ name: "MAYA CHEN" }], [], people).records, [{ id: "maya chen", member: "m-1" }], "rule 3, any case");
  same(dp.peopleToSave([{ name: "Sam Lee" }], [], people).records, [], "rule 3 never guesses between two");
}

/* ---------- A mention on screen ---------- */
{
  const people = [
    { id: "m-1", name: "Maya Patel", gone: false },
    { id: "m-2", name: "Bo Li", gone: false },
    { id: "m-5", name: "Dana Old", gone: true },
  ];
  const records = [
    { id: "maya chen", member: "m-1" },
    { id: "dana", member: "m-5" },
  ];
  same(
    dp.mentionParts("ask @Maya Chen or @bo li, not @Dana.", records, people),
    [
      { text: "ask " },
      { person: "m-1", name: "Maya Patel", gone: false },
      { text: " or " },
      { person: "m-2", name: "Bo Li", gone: false },
      { text: ", not " },
      { person: "m-5", name: "Dana Old", gone: true },
      { text: "." },
    ],
    "a comment's mentions show their people's names now; somebody removed is marked",
  );
  same(dp.mentionParts("no one here", records, people), [{ text: "no one here" }], "text with no mention is one part");
  same(dp.shownPerson("m-9", "New Person", people), { name: "New Person", gone: false }, "somebody not listed yet shows as written");
  same(dp.shownPerson("m-1", "Maya Chen", null), { name: "Maya Chen", gone: false }, "no directory: as written");
  same(dp.samePeople(records, [...records].reverse()), true, "the same records in any order");
  same(dp.samePeople(records, [{ id: "maya chen", member: "m-2" }, records[1]]), false, "another person under a name is another record");
}

/* ---------- The list `@` opens ---------- */
{
  const people = [
    { id: "m-1", name: "Maya Chen", gone: false },
    { id: "m-2", name: "Bo Li", gone: false },
    { id: "m-3", name: "Chen Wu", gone: false },
    { id: "m-4", name: "Alma Machen", gone: false },
    { id: "m-5", name: "Dana Old", gone: true },
  ];
  const names = (q, readers) => dp.peopleFor(q, people, readers).map((r) => `${r.person.name}${r.opens ? "" : " (can't)"}`);
  same(names("", null), ["Alma Machen", "Bo Li", "Chen Wu", "Maya Chen"], "everyone can open a note in Library; nobody removed is offered");
  same(
    names("", new Set(["m-2", "m-1"])),
    ["Bo Li", "Maya Chen", "Alma Machen (can't)", "Chen Wu (can't)"],
    "those who can open the note first, then everyone else",
  );
  same(names("chen", null), ["Chen Wu", "Maya Chen", "Alma Machen"], "starts with it, a word starts with it, holds it");
  same(names("CHEN", new Set(["m-4"])), ["Alma Machen", "Chen Wu (can't)", "Maya Chen (can't)"], "who can open it comes before how well the name fits");
  same(names("zzz", null), [], "nobody is called that");
  same(dp.cannotOpenNotice(people[1]), "Bo Li can't open this. Share it?", "what a pick below the line says");
  same(dp.canOpen(people[0], null), true, "Library: everyone");
  same(dp.canOpen(people[0], new Set(["m-2"])), false, "not one of its readers");
}

/* ---------- The records line carries people too ---------- */
{
  const links = [{ id: "plan.md", file: "f-plan" }];
  const people = [{ id: "maya-->chen", member: "m-1" }];
  const line = dl.recordsLine(links, people);
  assert.ok(!line.slice(4, -3).includes("-->"), "nothing in it ends the comment early");
  same(dl.splitLinkRecords(`# Note\n\n@Maya\n\n${line}\n`), { md: "# Note\n\n@Maya\n", records: links, people }, "it reads back what it wrote");
  same(dl.splitLinkRecords(`x\n\n${dl.recordsLine([], people)}\n`), { md: "x\n", records: [], people }, "people alone are a line too");
  same(dl.recordsLine([], []), "", "no records, no line");
}

/* ---------- Dates ---------- */
{
  // Wednesday, December 2, 2026.
  const today = { year: 2026, month: 12, day: 2 };
  const offers = (q) => dd.datesFor(q, today).map((o) => `${o.label}=${o.words}`);
  same(offers(""), ["Today=December 2, 2026"], "with nothing typed: today");
  same(offers("tod"), ["Today=December 2, 2026"]);
  same(offers("TOMORROW"), ["Tomorrow=December 3, 2026"], "in any case");
  same(offers("yesterday"), ["Yesterday=December 1, 2026"]);
  same(offers("friday"), ["Friday=December 4, 2026"], "a weekday is the next one");
  same(offers("wed"), ["Wednesday=December 9, 2026"], "today's weekday is next week's");
  same(offers("t"), ["Today=December 2, 2026", "Tomorrow=December 3, 2026", "Thursday=December 3, 2026"], "three at most");
  same(offers("sat"), ["Saturday=December 5, 2026"]);
  same(offers("mon"), ["Monday=December 7, 2026"]);
  same(offers("xyz"), [], "no such word");

  const typed = (q) => dd.datesFor(q, today).map((o) => o.words)[0] ?? null;
  for (const q of ["dec 5", "DEC 5", "december 5", "December 5", "5 dec", "5 december", "5 DECEMBER", "05/12", "5/12", "5-12", "05/12/26", "5/12/2026", "05-12-26", "5-12-2026"]) {
    same(typed(q), "December 5, 2026", `a typed date: ${q}`);
  }
  same(typed("28/11/27"), "November 28, 2027", "yy is 20yy");
  same(typed("1 jan"), "January 1, 2026", "no year is this year's");
  same(typed("may 9"), "May 9, 2026", "a month whose short name is its whole one");
  same(typed("29/02/2028"), "February 29, 2028", "a leap day that exists");
  for (const q of ["31/02", "29/02", "0/12", "5/13", "32 dec", "dec 0", "2026-12-05", "12/5/2", "5/12/202", "dec 5 2027", "decem 5", "5 d", "sept 5", "5.12", "5/12-26", "dec", "5"]) {
    same(typed(q), null, `not a date: ${q}`);
  }
  same(dd.datesFor("5 dec", today), [{ label: "December 5, 2026", hint: "Saturday", words: "December 5, 2026" }], "a typed date says its weekday");
  for (const q of ["5", "5 ", "5 d", "5 dece", "05 december", "dec ", "DEC 5", "december ", "5/", "5/1", "05-12-", "5/12/20", "may "]) {
    same(dd.dateBegun(q), true, `the start of a date: ${JSON.stringify(q)}`);
  }
  for (const q of ["5 x", "5 pm", "dec", "decem ", "sept ", "5 dec 2027", "5/12/20265", "x5", "5.1", "today ", ""]) {
    same(dd.dateBegun(q), false, `not the start of one: ${JSON.stringify(q)}`);
  }
  same(dd.dateWords({ year: 2026, month: 11, day: 28 }), "November 28, 2026", "written Notion's way");
  // The year's end: tomorrow and a weekday cross it.
  const eve = { year: 2026, month: 12, day: 31 };
  same(dd.datesFor("tomorrow", eve)[0].words, "January 1, 2027");
  same(dd.datesFor("mon", eve)[0].words, "January 4, 2027");
}

console.log(`people.test.mjs: ${checked} checks passed`);
