// Tags through the document API: the workspace's tag list, a tag or a value
// added to it, and a note's tags set by name.
//
//   GET  /api/agent/tags                         {tags: [{name, values, desc?, kind?}]}
//   POST /api/agent/tags  {name, values: [value] | kind: date|person, dryRun?}
//                                                → {tag, added, created?, unchanged?}
//   POST /api/agent/tag   {path, set: {<name>: value | null}, today?, dryRun?}
//                                                → {path, version, rev, tags, unchanged?}
//
// An agent only adds to the list: a new tag with its values, a new date or
// person tag, or values at the end of a tag's. Renaming and removing are a
// person's, in the app, which rewrites the notes that have the old name, and
// so is showing one of the four automatic tags.
//
// A date tag's value may be any words `dayNamed` reads (today, friday,
// "dec 20"), read on `today`, the caller's own day (src/docDates.ts): the
// line holds the day, 2026-12-20.
//
// A tag set here is written the way the app writes one (src/tags.ts,
// `writeTag`): the note's line for the tag, spelled as the list spells the
// tag and the value, and nothing else in the file changes. It is held to the
// list as every agent's write of a note is (tagList.ts), and written over the
// revision it read in the same write of the file list.

import { change, refuse, type Call } from "./agentCall";
import { finish } from "./agentDocs";
import { Refusal } from "./commit";
import { docExists, locate } from "./documents";
import { json, readJsonObject } from "./http";
import { mirrorAfter } from "./search";
import { changeTagList, noSuchTag, readTagList, todaySaid, valueRefusal } from "./tagList";
import { dayNamed, isoDay } from "../../src/docDates";
import { TAGS_MAX, isAutoTag, noteTags, tagNamed, tagProblem, withTag, writeTag, type TagDef } from "../../src/tags";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export async function getTags(c: Call): Promise<Response> {
  return json({ tags: await readTagList(c.env) });
}

/** Add a tag to the list, or values to a tag it has: what an agent may
 *  change of it. A value the tag has already, in any case, is left as the
 *  list spells it. */
export async function postTags(c: Call): Promise<Response> {
  const body = await readJsonObject(c.request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const kind = body.kind === "date" || body.kind === "person" ? body.kind : undefined;
  if (body.kind !== undefined && !kind) return json({ error: "kind is date or person, or none for a tag with values" }, 400);
  const values = Array.isArray(body.values) && body.values.every((v) => typeof v === "string") ? body.values.map((v: string) => v.trim()) : null;
  if (name === "" || (kind ? values !== null && values.length > 0 : values === null || values.length === 0)) {
    return json({ error: "name is the tag, and values what to add to it — doklin tags add status Blocked, or doklin tags add due --date" }, 400);
  }
  const done = await changeTagList(
    c.env,
    c.who.id,
    (tags) => {
      const had = tags.find((d) => same(d.name, name));
      if (kind || had?.kind) {
        // A date or person tag is made once and has no values to add.
        if (had && had.kind === kind) return { tags, value: { tag: had, added: [], unchanged: true } };
        if (had) {
          const is = had.kind === "date" ? "a date tag" : had.kind === "person" ? "a person tag" : "a tag with values";
          return new Refusal(400, `${had.name} is ${is} already — ask the person you work for which to use`, { code: "tag_list" });
        }
        const def: TagDef = { name, values: [], kind };
        const wrong = tagProblem(def, tags);
        if (wrong) return new Refusal(400, wrong, { code: "tag_list" });
        if (tags.length >= TAGS_MAX) {
          return new Refusal(400, `this workspace has ${TAGS_MAX} tags, the most it can have — ask the person you work for which to use`, { code: "tag_list" });
        }
        return { tags: withTag(tags, name, def), value: { tag: def, added: [], created: true } };
      }
      const added: string[] = [];
      for (const v of values ?? []) {
        if (![...(had?.values ?? []), ...added].some((o) => same(o, v))) added.push(v);
      }
      const def: TagDef = had ? { ...had, values: [...had.values, ...added] } : { name, values: added };
      const wrong = tagProblem(def, tags, had?.name);
      if (wrong) return new Refusal(400, wrong, { code: "tag_list" });
      if (!had && tags.length >= TAGS_MAX) {
        return new Refusal(400, `this workspace has ${TAGS_MAX} tags, the most it can have — ask the person you work for which to use`, { code: "tag_list" });
      }
      const value = { tag: def, added, ...(had ? {} : { created: true }), ...(added.length === 0 ? { unchanged: true } : {}) };
      return { tags: withTag(tags, had?.name ?? name, def), value };
    },
    body.dryRun === true,
  );
  if (done instanceof Refusal) return refuse(done);
  return json({ ...done.value, ...(done.wrote ? {} : { written: false }) });
}

export async function postTag(c: Call): Promise<Response> {
  const body = await readJsonObject(c.request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const path = typeof body.path === "string" ? body.path : "";
  const set = body.set;
  const asked = set !== null && typeof set === "object" && !Array.isArray(set) ? Object.entries(set as Record<string, unknown>) : [];
  if (asked.length === 0 || asked.some(([, v]) => v !== null && typeof v !== "string")) {
    return json({ error: "set is {<tag>: value} — a value from the list, or null to remove the tag" }, 400);
  }
  const today = todaySaid(body.today);
  const list = await readTagList(c.env);

  // Each tag and value as the list spells them, or why one isn't the list's.
  const changes: { def: TagDef; value: string | null }[] = [];
  for (const [name, raw] of asked) {
    const def = tagNamed(name.trim(), list);
    if (!def) return refuse(noSuchTag(name.trim(), list));
    if (isAutoTag(def)) return refuse(valueRefusal(def, "")!);
    if (raw === null) {
      changes.push({ def, value: null });
      continue;
    }
    const words = (raw as string).trim();
    const day = def.kind === "date" ? dayNamed(words, today) : null;
    const typed = day ? isoDay(day) : words;
    const wrong = valueRefusal(def, typed);
    if (wrong) return refuse(wrong);
    changes.push({ def, value: def.kind ? typed : def.values.find((v) => same(v, typed))! });
  }
  // In the list's order, whatever order the request names them in: lines
  // a note doesn't have yet are added in that order.
  changes.sort((a, b) => list.indexOf(a.def) - list.indexOf(b.def));

  const done = await change(
    c,
    async (tx) => {
      const at = await locate(tx.index, path, null);
      if (at instanceof Refusal) return at;
      const { doc } = at;
      if (!docExists(doc)) return new Refusal(404, `there is no document at "${path}"`);
      if (at.asked === "html" || !doc.md) {
        return new Refusal(400, `${doc.stem} has only an html version — tags are a note's, in its markdown`, { code: "html_only" });
      }
      const now = await tx.readText(doc.md.fid);
      if (now === null) return new Refusal(503, "its content has not finished syncing — try again in a moment");
      let text = now;
      for (const { def, value } of changes) text = writeTag(text, def.name, value === null ? null : { name: def.name, value });
      const written = await finish(tx, doc, "md", doc.md, doc.md.file.path, new TextEncoder().encode(text));
      return { path: written.path, version: "md", rev: written.rev, tags: noteTags(text, list), ...(written.unchanged ? { unchanged: true } : {}) };
    },
    body.dryRun === true,
  );
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  return json({ ...done.value, ...(done.wrote ? {} : { written: false }) });
}

