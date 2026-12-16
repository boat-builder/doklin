// Tags: a note's tags, as lines of its frontmatter, and the rules of the
// workspace's one list of them.
//
// A note's tag is an unindented `key: value` line in its frontmatter block
// (src/frontmatter.ts), `status: Doing`. The list says which keys are tags,
// what each takes and what it means. A choice tag takes one of its values;
// a date tag takes a day, written as YAML writes one, `due: 2026-12-20`, so
// that it reads as a date everywhere and sorts as text. It is a connected workspace's,
// kept in Library's file list with nothing in anyone's folder: the app reads it from
// the status (`CloudStatus.tags`) and changes it through the backend, and a
// folder that isn't connected has none.
//
// Nothing in a note holds it to the list, so the writers do: the picker is
// the only way a person sets a tag, and the worker checks what an agent
// writes. Readers are lenient: a value that isn't in the list is still the
// note's, shown marked and never dropped. Matching is case-insensitive
// everywhere, and what shows is the list's spelling.
//
// The iPhone ports this (ios/DoklinKit/Sources/DoklinKit/Markdown/Tags.swift),
// the Mac's search reads a note's lines in Rust (src-tauri/src/tags.rs), and
// the sync engine checks and changes the list in Rust
// (engine/src/cloud/tags.rs). All four are held to
// verify-harness/tags-fixture.json: change all four.

import { dayNamed, dayOfIso, isoDay, type Day } from "./docDates";
import { splitFrontmatter } from "./frontmatter";

/** A tag of the list: its name, what a note can hold for it, and what that
 *  means, for the people and agents who set it. A choice tag's `values`, in
 *  order; a date tag (`kind: "date"`) has none, and a note holds a day. */
export type TagDef = { name: string; values: string[]; desc?: string; kind?: "date" };

/** An unindented `key: …` line of a block. `value` is null when the line
 *  isn't a pair: an empty value, a list or map, a block scalar, or a line
 *  an indented run belongs to. */
export type KeyedLine = { key: string; value: string | null };

/** A note's tag, spelled as the list spells it. `known`: the value is one of
 *  the tag's, or a date tag's a day that exists; a value that isn't shows
 *  marked. */
export type NoteTag = { name: string; value: string; known: boolean };

/** How a filter of a date tag compares a note's day with its own. */
export type DayCompare = "<" | "<=" | ">" | ">=";

/** A search's tag token: notes whose tag holds `value`, or (null) that have
 *  the tag at all. With `op`, a date tag's: notes whose day is before or
 *  after `value`, a day written "2026-12-20". */
export type TagFilter = { name: string; value: string | null; op?: DayCompare };

// The engine reads these from here (engine/build.rs): keep each on one line
// in exactly this shape.
export const NAME_MAX = 40;
export const VALUE_MAX = 60;
export const DESC_MAX = 1000;
/** Tags in a workspace's list, and values in a tag, at most. */
export const TAGS_MAX = 50;
export const VALUES_MAX = 50;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const length = (s: string) => [...s].length;

/** Whether a note holds a day for the tag rather than one of its values. */
export const isDateTag = (def: TagDef): boolean => def.kind === "date";

/* ---------- The block, line by line ---------- */

type Entry = KeyedLine & {
  /** Where the line starts, and where its run ends (after its newline):
   *  what a write replaces. */
  from: number;
  end: number;
};

type Block = {
  /** Where the lines inside the fences start, and where the closing fence
   *  does. */
  start: number;
  close: number;
  /** Where the block ends: the body starts here. */
  headEnd: number;
  /** The block's own line ending: its first line's. */
  eol: string;
  entries: Entry[];
  /** Every line inside the fences, with where it starts and ends. */
  lines: { from: number; end: number; text: string }[];
};

function blockOf(text: string): Block | null {
  const { head } = splitFrontmatter(text);
  if (!head) return null;
  const firstNl = head.indexOf("\n");
  const start = firstNl + 1;
  const last = head.endsWith("\n") ? head.length - 1 : head.length;
  const close = head.lastIndexOf("\n", last - 1) + 1;
  const eol = head.slice(0, firstNl).endsWith("\r") ? "\r\n" : "\n";
  const lines: Block["lines"] = [];
  for (let at = start; at < close; ) {
    const nl = text.indexOf("\n", at);
    const end = nl + 1;
    lines.push({ from: at, end, text: text.slice(at, nl).replace(/\r$/, "") });
    at = end;
  }
  const indented = (s: string) => s.startsWith(" ") || s.startsWith("\t");
  const blank = (s: string) => s.trim() === "";
  const entries: Entry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const keyed = keyedLine(lines[i].text);
    if (!keyed) continue;
    // The run that belongs to it: the indented lines after it, with any
    // blank lines between them, up to the last indented one.
    let runEnd = i;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (indented(lines[j].text) && !blank(lines[j].text)) runEnd = j;
      else if (!blank(lines[j].text)) break;
    }
    entries.push({
      key: keyed.key,
      value: runEnd > i ? null : keyed.value,
      from: lines[i].from,
      end: lines[runEnd].end,
    });
    i = runEnd;
  }
  return { start, close, headEnd: head.length, eol, entries, lines };
}

/** A line's key and value: the text before the first `:` that a space, a
 *  tab or the line's end follows, and the scalar after it. */
function keyedLine(line: string): KeyedLine | null {
  if (line === "" || /^[\s#-]/.test(line)) return null;
  for (let at = 0; ; ) {
    const colon = line.indexOf(":", at);
    if (colon === -1) return null;
    const next = line[colon + 1];
    if (next === undefined || next === " " || next === "\t") {
      const key = line.slice(0, colon).trimEnd();
      if (!key) return null;
      return { key, value: scalarOf(line.slice(colon + 1).trim()) };
    }
    at = colon + 1;
  }
}

/** What may follow a quoted value: nothing, or a comment. */
const trailerOk = (rest: string) => rest.trim() === "" || /^\s+#/.test(rest);

/** A double-quoted value at the start of `s`, with where it ends. Its
 *  escapes are `\"` and `\\`; any other makes it not a value. */
function doubleQuoted(s: string): { value: string; end: number } | null {
  let value = "";
  for (let i = 1; i < s.length; i += 1) {
    const c = s[i];
    if (c === '"') return { value, end: i + 1 };
    if (c === "\\") {
      const n = s[i + 1];
      if (n !== '"' && n !== "\\") return null;
      value += n;
      i += 1;
    } else {
      value += c;
    }
  }
  return null;
}

/** A single-quoted value at the start of `s`: `''` is a quote. */
function singleQuoted(s: string): { value: string; end: number } | null {
  let value = "";
  for (let i = 1; i < s.length; i += 1) {
    if (s[i] !== "'") {
      value += s[i];
    } else if (s[i + 1] === "'") {
      value += "'";
      i += 1;
    } else {
      return { value, end: i + 1 };
    }
  }
  return null;
}

/** One scalar, or null: empty, a list or map, a block scalar, or YAML's
 *  anchors, aliases, tags and reserved marks. A bare value ends at a `#`
 *  that a space comes before, as a YAML comment does. */
function scalarOf(rest: string): string | null {
  if (rest === "") return null;
  if (rest[0] === '"' || rest[0] === "'") {
    const q = rest[0] === '"' ? doubleQuoted(rest) : singleQuoted(rest);
    if (!q || !trailerOk(rest.slice(q.end))) return null;
    return q.value;
  }
  if (/^[[{|>&*!%@`]/.test(rest)) return null;
  const bare = rest.replace(/[ \t]+#.*$/, "").trimEnd();
  return bare === "" ? null : bare;
}

/** The unindented `key: …` lines of a note's block, in order. A note with
 *  no block has none. */
export function keyedLines(text: string): KeyedLine[] {
  return (blockOf(text)?.entries ?? []).map(({ key, value }) => ({ key, value }));
}

/* ---------- A note's tags ---------- */

/** The note's tags, in the list's order. A tag's line is the first line
 *  keyed by its name; one that isn't a pair gives the note no value. */
export function noteTags(text: string, list: TagDef[]): NoteTag[] {
  const lines = keyedLines(text);
  const out: NoteTag[] = [];
  for (const def of list) {
    const line = lines.find((l) => same(l.key, def.name));
    if (!line || line.value === null) continue;
    const value = line.value;
    if (isDateTag(def)) {
      out.push({ name: def.name, value, known: dayOfIso(value) !== null });
      continue;
    }
    const known = def.values.find((v) => same(v, value));
    out.push({ name: def.name, value: known ?? value, known: known !== undefined });
  }
  return out;
}

/** Whether the block holds anything besides the note's tags: what the
 *  *Frontmatter* disclosure is shown for. */
export function hasOtherFrontmatter(text: string, list: TagDef[]): boolean {
  const block = blockOf(text);
  if (!block) return false;
  const tagLines = new Set<number>();
  for (const def of list) {
    const entry = block.entries.find((e) => same(e.key, def.name));
    if (entry && entry.value !== null) tagLines.add(entry.from);
  }
  return block.lines.some((l) => !tagLines.has(l.from) && l.text.trim() !== "");
}

/** A value as a line holds it: bare, unless YAML would read it otherwise
 *  (Obsidian and other tools read the same text Doklin does). */
export function quoteValue(value: string): string {
  const plain =
    !/[:#,[\]{}"']/.test(value) &&
    !/^[-?!&*|>%@` ]/.test(value) &&
    !/^(true|false|yes|no|null|~)$/i.test(value);
  return plain ? value : `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Put `line` where the line keyed `at` is (its indented run with it), or
 *  after the line keyed `after`, or at the end of the block, or in a new
 *  block at the top; null removes the line, and a block left with no lines
 *  goes, fences and all. Nothing else in the file changes. */
function writeLine(text: string, at: string, line: string | null, after?: string): string {
  const block = blockOf(text);
  if (!block) {
    if (line === null) return text;
    const eol = /^[^\n]*\r\n/.test(text) ? "\r\n" : "\n";
    return `---${eol}${line}${eol}---${eol}${text}`;
  }
  const found = block.entries.find((e) => same(e.key, at));
  if (found) {
    if (line !== null) return text.slice(0, found.from) + line + block.eol + text.slice(found.end);
    // The block goes when this was its last line, unless the body would
    // then read as a block of its own (a rule at its top, and another).
    const emptied = found.from === block.start && found.end === block.close;
    const body = text.slice(block.headEnd);
    if (emptied && splitFrontmatter(body).head === "") return body;
    return text.slice(0, found.from) + text.slice(found.end);
  }
  if (line === null) return text;
  const anchor = after === undefined ? undefined : block.entries.find((e) => same(e.key, after));
  const where = anchor ? anchor.end : block.close;
  return text.slice(0, where) + line + block.eol + text.slice(where);
}

/** Set a note's tag: the line keyed `at` (the tag's name, or its old name
 *  in a rename) becomes `tag`, spelled as the caller gives it. Null clears
 *  it. A set followed by a clear gives back the original bytes. */
export function writeTag(text: string, at: string, tag: { name: string; value: string } | null): string {
  return writeLine(text, at, tag ? `${tag.name}: ${quoteValue(tag.value)}` : null);
}

/* ---------- Names and values ---------- */

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;

/** Why `name` can't be a tag's name in `list` (a sentence), or null. `except`
 *  is the tag being renamed, whose own name doesn't count. */
export function nameProblem(name: string, list: TagDef[], except?: string): string | null {
  if (name === "") return "A tag needs a name.";
  if (length(name) > NAME_MAX) return `A tag's name can be ${NAME_MAX} characters at most.`;
  if (!NAME_RE.test(name) || /\s$/.test(name)) {
    return "A tag's name holds letters, digits, spaces, _ and -, and starts and ends with a letter or a digit.";
  }
  const taken = list.find((d) => same(d.name, name) && !(except !== undefined && same(d.name, except)));
  return taken ? `There's already a tag called ${taken.name}.` : null;
}

/** Why `value` can't be a value beside `others` (a sentence), or null. */
export function valueProblem(value: string, others: string[]): string | null {
  if (value === "") return "A value can't be empty.";
  if (length(value) > VALUE_MAX) return `A value can be ${VALUE_MAX} characters at most.`;
  if (/[\u0000-\u001f\u007f]/.test(value)) return "A value is one line of text.";
  if (value !== value.trim()) return "A value can't start or end with a space.";
  const twin = others.find((o) => same(o, value));
  return twin ? `${twin} is there twice.` : null;
}

/** Why `def` can't be a tag beside the others of `list` (a sentence), or
 *  null. `except` is the tag being renamed, whose own name doesn't count. */
export function tagProblem(def: TagDef, list: TagDef[], except?: string): string | null {
  const named = nameProblem(def.name, list, except);
  if (named) return named;
  if (def.kind !== undefined && def.kind !== "date") return "A tag takes one of its values, or a date.";
  if (isDateTag(def) && def.values.length > 0) return "A date tag has no values: a note holds a day.";
  if (!isDateTag(def) && def.values.length === 0) return "A tag needs at least one value.";
  if (def.values.length > VALUES_MAX) return `A tag can have ${VALUES_MAX} values at most.`;
  for (let i = 0; i < def.values.length; i += 1) {
    const wrong = valueProblem(def.values[i], def.values.slice(0, i));
    if (wrong) return wrong;
  }
  if (def.desc !== undefined && length(def.desc) > DESC_MAX) return `What a tag's values mean can be ${DESC_MAX} characters at most.`;
  return null;
}

/** Why a workspace's list can't be `list` (a sentence naming the tag), or
 *  null: what the worker refuses a list's `tags` for. */
export function listProblem(list: TagDef[]): string | null {
  if (list.length > TAGS_MAX) return `A workspace can have ${TAGS_MAX} tags at most.`;
  for (let i = 0; i < list.length; i += 1) {
    const wrong = tagProblem(list[i], list.slice(0, i));
    if (wrong) return `${list[i].name}: ${wrong}`;
  }
  return null;
}

/* ---------- Changing the list ---------- */

// Whoever changes the list says what one tag is now, or that it is gone,
// over the list as it is when the change lands: two changes of one tag at
// once, and the later one wins. The engine folds the changes a device has
// queued the same way (engine/src/cloud/tags.rs): change both.

/** The list with the tag that was `at` now `def` — in its place, or at the
 *  end when no tag is called `at` — and no other tag of `def`'s name. */
export function withTag(list: TagDef[], at: string, def: TagDef): TagDef[] {
  const i = list.findIndex((d) => same(d.name, at));
  const kept = list.filter((d, j) => j === i || !same(d.name, def.name));
  const k = i === -1 ? -1 : kept.indexOf(list[i]);
  return k === -1 ? [...kept, def] : kept.map((d, j) => (j === k ? def : d));
}

/** The list without the tag called `name`. */
export const withoutTag = (list: TagDef[], name: string): TagDef[] => list.filter((d) => !same(d.name, name));

/* ---------- Search ---------- */

/** A date tag's filter from what follows its name: a day, or `<`, `<=`, `>`
 *  or `>=` and a day, in any words `dayNamed` reads ("today", "friday",
 *  "dec 20", "2026-12-20"), on the day `today`. The day is written
 *  "2026-12-20"; words that name none are kept as typed, and find nothing. */
export function dayFilter(name: string, typed: string, today: Day): TagFilter {
  const m = /^(<=|>=|<|>)?\s*(.*)$/s.exec(typed.trim())!;
  const day = dayNamed(m[2], today);
  const value = day ? isoDay(day) : m[2];
  return m[1] ? { name, value, op: m[1] as DayCompare } : { name, value };
}

/** Whether the day `held` (a line's value) is `op` the day `asked`: both
 *  must be days written "2026-12-20", which compare as text. */
export function dayHolds(held: string, op: DayCompare, asked: string): boolean {
  if (!dayOfIso(held) || !dayOfIso(asked)) return false;
  switch (op) {
    case "<":
      return held < asked;
    case "<=":
      return held <= asked;
    case ">":
      return held > asked;
    case ">=":
      return held >= asked;
  }
}

/** A search box's text, split into the words a search looks for and its
 *  tag tokens: `name:value`, either side in double quotes when it holds a
 *  space (`status:"In progress"`). Only a listed tag's name makes a token;
 *  any other `x:y` is text. Values are spelled as the list spells them; a
 *  date tag's is a day, with `<`, `<=`, `>` or `>=` before it to ask for the
 *  days before or after (`due:<today`, `due:>="dec 20"`), read on the day
 *  `today` (`dayFilter`). With no token, the text is the query as typed. */
export function searchQuery(q: string, list: TagDef[], today: Day): { text: string; tags: TagFilter[] } {
  const words: string[] = [];
  for (let i = 0; i < q.length; ) {
    if (/\s/.test(q[i])) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < q.length && !/\s/.test(q[j])) {
      if (q[j] === '"') {
        const close = q.indexOf('"', j + 1);
        j = close === -1 ? q.length : close + 1;
      } else {
        j += 1;
      }
    }
    words.push(q.slice(i, j));
    i = j;
  }
  const tags: TagFilter[] = [];
  const text: string[] = [];
  for (const word of words) {
    const m = /^(?:"([^"]+)"|([^\s:"]+)):(<=|>=|<|>)?(?:"([^"]+)"|([^\s"]+))$/.exec(word);
    const def = m ? list.find((d) => same(d.name, m[1] ?? m[2])) : undefined;
    if (!m || !def) {
      text.push(word);
      continue;
    }
    const typed = (m[4] ?? m[5]).trim();
    if (isDateTag(def)) {
      tags.push(dayFilter(def.name, `${m[3] ?? ""}${typed}`, today));
    } else {
      const value = `${m[3] ?? ""}${typed}`;
      tags.push({ name: def.name, value: def.values.find((v) => same(v, value)) ?? value });
    }
  }
  return tags.length === 0 ? { text: q.trim(), tags } : { text: text.join(" "), tags };
}

/** Whether a note's text has the tags a search asks for. */
export function matchesTags(text: string, filters: TagFilter[]): boolean {
  if (filters.length === 0) return true;
  const lines = keyedLines(text);
  return filters.every((f) => {
    const line = lines.find((l) => same(l.key, f.name));
    if (!line || line.value === null) return false;
    if (f.op) return f.value !== null && dayHolds(line.value, f.op, f.value);
    return f.value === null || same(line.value, f.value);
  });
}
