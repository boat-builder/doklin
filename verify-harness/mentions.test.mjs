// Unit tests for whom a change newly mentions (src/docPeople.ts): a note's
// markdown with its code taken out, how many times a document mentions each
// person, and who is told when that grows. The cases of
// mentions-fixture.json are the ones the engine's count answers too
// (engine/src/cloud/mentions.rs). Run:
//
//   node verify-harness/mentions.test.mjs
//
// (Compiles the module through vite, as people.test.mjs does.)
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
const fx = JSON.parse(readFileSync(path.join(repoRoot, "verify-harness/mentions-fixture.json"), "utf8"));

let checked = 0;
const same = (actual, expected, what) => {
  assert.deepStrictEqual(actual, expected, what);
  checked += 1;
};
const counted = (doc) => dp.mentionCounts(doc.md, doc.bodies, doc.records);

/* ---------- The cases the engine answers too ---------- */
for (const c of fx.prose) same(dp.proseOf(c.md), c.prose, `prose: ${c.about}`);
for (const c of fx.counts) same(Object.fromEntries(counted(c)), c.counts, `counts: ${c.about}`);
for (const c of fx.news) same(dp.newlyMentioned(counted(c.before), counted(c.after)), c.new, `news: ${c.about}`);

/* ---------- Said again by hand, so the fixture is not its own judge ---------- */
{
  const maya = [{ id: "maya chen", member: "m-1" }];
  const count = (md, bodies = []) => dp.mentionCounts(md, bodies, maya).get("m-1") ?? 0;
  same(count("@Maya Chen"), 1, "one mention");
  same(count("@Maya Chen and @Maya Chen"), 2, "two mentions");
  same(count("    @Maya Chen"), 1, "an indented line is text here: only a fence and a span are code");
  same(count("```\n@Maya Chen\n```"), 0, "none in a fence");
  same(count("a `@Maya Chen` b"), 0, "none in a code span");
  same(count("[@Maya Chen](x.md)"), 1, "a link's words are counted: the count reads text, not a parsed note");
  same(count("{==@Maya Chen==}{>>#abcd<<}"), 1, "the words a comment is on are the note's");
  same(count(null, ["@Maya Chen", "@Maya Chen"]), 2, "comments alone");
  same(count("@Maya Chenoweth"), 0, "another name");

  // A code span is one space, so what follows it starts a word.
  same(dp.proseOf("x`y`@Maya Chen"), "x @Maya Chen", "a span leaves a space");
  same(count("x`y`@Maya Chen"), 1, "a mention right after a span");

  const told = (before, after) => dp.newlyMentioned(new Map(Object.entries(before)), new Map(Object.entries(after)));
  same(told({}, {}), [], "nothing, nobody");
  same(told({ "m-1": 1 }, { "m-1": 1 }), [], "as many as before");
  same(told({ "m-1": 2 }, { "m-1": 1 }), [], "fewer");
  same(told({ "m-1": 1 }, { "m-1": 2, "m-3": 1, "m-2": 1 }), ["m-1", "m-2", "m-3"], "more, and new ones, by id");
}

console.log(`mentions: ${checked} checks passed`);
