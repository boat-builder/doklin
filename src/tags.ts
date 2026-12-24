// Tags: a note's tags, as lines of its frontmatter, and the rules of the
// workspace's one list of them.
//
// A note's tag is an unindented `key: value` line in its frontmatter block
// (src/frontmatter.ts), `status: Doing`. The list says which keys are tags,
// what each takes and what it means. A choice tag takes one of its values;
// a date tag takes a day, written as YAML writes one, `due: 2026-12-20`, so
// that it reads as a date everywhere and sorts as text; a person tag takes a
// person of the workspace, by name, `owner: Maya Chen`.
//
// Four more are every document's without anybody writing them: when it was
// made and by whom, and when its text last changed and by whom (`AutoKind`).
// They come from the file list, never from a note's lines. They are found
// by their names whether or not the list holds them; the list holding one
// is what shows it under every note's title. It is a connected workspace's,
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
// and the sync engine checks and changes the list in Rust, which the Mac's
// search reads a note's lines with (engine/src/cloud/tags.rs). All three are
// held to verify-harness/tags-fixture.json: change all three.

import { dayNamed, dayOfIso, dayShort, isoDay, type Day } from "./docDates";
import { foldName, type Person } from "./docPeople";
import { splitFrontmatter } from "./frontmatter";
import type { PersonRecord } from "./metaFile";

/** The four tags every document has without anybody writing them. */
export type AutoKind = "created" | "createdBy" | "edited" | "editedBy";

/** What a tag holds, beside a choice tag's values (no kind): a day, a
 *  person, or one of the four automatic ones. */
export type TagKind = "date" | "person" | AutoKind;

/** A tag of the list: its name, what a note can hold for it, and what that
 *  means, for the people and agents who set it. A choice tag's `values`, in
 *  order; any other kind has none. */
export type TagDef = { name: string; values: string[]; desc?: string; kind?: TagKind };

/** Each automatic tag's name: the only name it has, and one no other tag
 *  can take. */
export const AUTO_NAMES: Record<AutoKind, string> = {
  created: "Created",
  createdBy: "Created by",
  edited: "Edited",
  editedBy: "Edited by",
};

export const AUTO_KINDS = Object.keys(AUTO_NAMES) as AutoKind[];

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

/** How a filter compares: a day before or after (a date tag's, or an
 *  automatic time's), or `!=`, a value other than its own. */
export type TagCompare = DayCompare | "!=";

/** A search's tag token: notes whose tag holds `value`, or (null) that have
 *  the tag at all. With `op`: `!=`, notes whose tag holds another value;
 *  else a date tag's, notes whose day is before or after `value`, a day
 *  written "2026-12-20". With `person`: a person tag's, or Created by's or
 *  Edited by's, the member id of the person `value` names, as whoever asks
 *  found them (`personFilters`); a line holds it when the record its name
 *  is filed under is that person's, so a line still saying a renamed
 *  person's old name is theirs. With `span`: Created's or Edited's, when
 *  the day `value` begins and the next one does where the asker is, in ms
 *  (`withSpans`): a time is compared with that whole day. */
export type TagFilter = { name: string; value: string | null; op?: TagCompare; person?: string; span?: [number, number] };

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

/** Whether the tag takes one of its values: a tag with no kind. */
export const isChoiceTag = (def: TagDef): boolean => def.kind === undefined;

/** Whether a note holds a day for the tag rather than one of its values. */
export const isDateTag = (def: TagDef): boolean => def.kind === "date";

/** Whether the tag is one of the four every document has, never a line. */
export const isAutoTag = (def: TagDef): boolean => AUTO_KINDS.includes(def.kind as AutoKind);

/** The automatic tag a name means, in any case, or null. */
export function autoKindNamed(name: string): AutoKind | null {
  return AUTO_KINDS.find((k) => same(AUTO_NAMES[k], name.trim())) ?? null;
}

/** Whether a filter of the tag compares days: a date tag's, and the two
 *  automatic times'. */
export const comparesDays = (def: TagDef): boolean =>
  def.kind === "date" || def.kind === "created" || def.kind === "edited";

/** The tag `name` means: the list's, else an automatic one's, which every
 *  document has whether or not the list shows it. */
export function tagNamed(name: string, list: readonly TagDef[]): TagDef | null {
  const listed = list.find((d) => same(d.name, name));
  if (listed) return listed;
  const auto = autoKindNamed(name);
  return auto ? { name: AUTO_NAMES[auto], values: [], kind: auto } : null;
}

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

/** A note's tag from the value its line holds, spelled as the list spells
 *  it; null for an automatic tag, which no line holds. */
export function noteTagOf(def: TagDef, value: string): NoteTag | null {
  if (isAutoTag(def)) return null;
  if (def.kind === "person") return { name: def.name, value, known: true };
  if (def.kind === "date") return { name: def.name, value, known: dayOfIso(value) !== null };
  const known = def.values.find((v) => same(v, value));
  return { name: def.name, value: known ?? value, known: known !== undefined };
}

/** What a chip says for a note's tag of `def`: a date tag's day as
 *  "Dec 20" (`dayShort`, on the day `today`), anything else as its line
 *  holds it. */
export function tagShown(def: TagDef | undefined, tag: NoteTag, today: Day): string {
  const day = def?.kind === "date" ? dayOfIso(tag.value) : null;
  return day ? dayShort(day, today) : tag.value;
}

/** The note's tags, in the list's order. A tag's line is the first line
 *  keyed by its name; one that isn't a pair gives the note no value. */
export function noteTags(text: string, list: TagDef[]): NoteTag[] {
  const lines = keyedLines(text);
  const out: NoteTag[] = [];
  for (const def of list) {
    const line = lines.find((l) => same(l.key, def.name));
    if (!line || line.value === null) continue;
    const tag = noteTagOf(def, line.value);
    if (tag) out.push(tag);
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
    if (isAutoTag(def)) continue;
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

/** What each automatic tag shows, for a sentence about its name. */
const AUTO_SAYS: Record<AutoKind, string> = {
  created: "when a document was made",
  createdBy: "who made a document",
  edited: "when a document last changed",
  editedBy: "who last changed a document",
};

/** Why `name` can't be a tag's name in `list` (a sentence), or null. `except`
 *  is the tag being renamed, whose own name doesn't count. The automatic
 *  tags' names are theirs alone. */
export function nameProblem(name: string, list: TagDef[], except?: string): string | null {
  if (name === "") return "A tag needs a name.";
  if (length(name) > NAME_MAX) return `A tag's name can be ${NAME_MAX} characters at most.`;
  if (!NAME_RE.test(name) || /\s$/.test(name)) {
    return "A tag's name holds letters, digits, spaces, _ and -, and starts and ends with a letter or a digit.";
  }
  const auto = autoKindNamed(name);
  if (auto) return `${AUTO_NAMES[auto]} is the tag that shows ${AUTO_SAYS[auto]}: give this one another name.`;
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
  if (def.kind !== undefined && def.kind !== "date" && def.kind !== "person" && !isAutoTag(def)) {
    return "A tag takes one of its values, a date or a person.";
  }
  if (isAutoTag(def)) {
    const own = AUTO_NAMES[def.kind as AutoKind];
    if (def.name !== own) return `The tag that shows ${AUTO_SAYS[def.kind as AutoKind]} is called ${own}.`;
    const twin = list.find((d) => same(d.name, own) && !(except !== undefined && same(d.name, except)));
    if (twin) return `${own} is already shown.`;
  } else {
    const named = nameProblem(def.name, list, except);
    if (named) return named;
  }
  if (def.kind === undefined && def.values.length === 0) return "A tag needs at least one value.";
  if (def.kind === "date" && def.values.length > 0) return "A date tag has no values: a note holds a day.";
  if (def.kind === "person" && def.values.length > 0) return "A person tag has no values: a note holds a person.";
  if (isAutoTag(def) && def.values.length > 0) return `${def.name} has no values.`;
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

/** A filter of a tag that compares days (`comparesDays`) from what follows
 *  its name: a day, or `<`, `<=`, `>`, `>=` or `!=` and a day, in any words
 *  `dayNamed` reads ("today", "friday", "dec 20", "2026-12-20"), on the day
 *  `today`. The day is written "2026-12-20"; words that name none are kept
 *  as typed, and find nothing. */
export function dayFilter(name: string, typed: string, today: Day): TagFilter {
  const m = /^(<=|>=|!=|<|>)?\s*(.*)$/s.exec(typed.trim())!;
  const day = dayNamed(m[2], today);
  const value = day ? isoDay(day) : m[2];
  return m[1] ? { name, value, op: m[1] as TagCompare } : { name, value };
}

/** A filter of `def` from what follows its name, `=` gone: a day for one
 *  that compares days (`dayFilter`), else a value — spelled as the list
 *  spells it — with `!=` before it for any other. Another comparison is
 *  part of the value. */
export function tagFilter(def: TagDef, typed: string, today: Day): TagFilter {
  if (comparesDays(def)) return dayFilter(def.name, typed, today);
  const m = /^(!=)?\s*(.*)$/s.exec(typed.trim())!;
  const value = def.values.find((v) => same(v, m[2])) ?? m[2];
  return m[1] ? { name: def.name, value, op: "!=" } : { name: def.name, value };
}

/** Whether the day `held` (a line's value) is `op` the day `asked`: both
 *  must be days written "2026-12-20", which compare as text. */
export function dayHolds(held: string, op: TagCompare, asked: string): boolean {
  if (!dayOfIso(held) || !dayOfIso(asked)) return false;
  switch (op) {
    case "!=":
      return held !== asked;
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
 *  space (`status:"In progress"`). Only a listed tag's name, or an automatic
 *  one's, makes a token; any other `x:y` is text. `!=` before a value asks
 *  for the notes with another (`status:!=Done`). Values are spelled as the
 *  list spells them; a date's is a day, with `<`, `<=`, `>` or `>=` before
 *  it to ask for the days before or after (`due:<today`, `due:>="dec 20"`),
 *  read on the day `today` (`tagFilter`). With no token, the text is the
 *  query as typed. */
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
    const m = /^(?:"([^"]+)"|([^\s:"]+)):(<=|>=|!=|<|>)?(?:"([^"]+)"|([^\s"]+))$/.exec(word);
    const def = m ? tagNamed(m[1] ?? m[2], list) : null;
    if (!m || !def) {
      text.push(word);
      continue;
    }
    tags.push(tagFilter(def, `${m[3] ?? ""}${(m[4] ?? m[5]).trim()}`, today));
  }
  return tags.length === 0 ? { text: q.trim(), tags } : { text: text.join(" "), tags };
}

/** Whether a note's value for a tag (null: it has none) holds a filter.
 *  `!=` asks for another value, so a note with none holds no filter.
 *  `member`: whom the value names, by the record its name is filed under,
 *  which a filter of a person (`person`) is held to; a value no record
 *  holds is held to the filter's name. */
export function valueHolds(held: string | null, f: TagFilter, member?: string): boolean {
  if (held === null) return false;
  if (f.value === null) return f.op === undefined;
  if (f.person !== undefined && member !== undefined) return (member === f.person) !== (f.op === "!=");
  if (f.op === "!=") return !same(held, f.value);
  if (f.op) return dayHolds(held, f.op, f.value);
  return same(held, f.value);
}

/** Why a filter of `def` asks for nothing a note can hold (a sentence), or
 *  null. Only a tag that compares days takes `<`, `<=`, `>` and `>=`, and
 *  its value must then be a day written "2026-12-20". */
export function filterProblem(def: TagDef, f: TagFilter): string | null {
  if (f.op !== undefined && f.value === null) return `${def.name}${f.op} needs a value after it.`;
  if (f.op !== undefined && f.op !== "!=" && !comparesDays(def)) {
    return `${def.name} is not a date: only = and != ask for its values.`;
  }
  if (comparesDays(def) && f.value !== null && !dayOfIso(f.value)) {
    return `${def.name} takes a day, as 2026-12-20, today, tomorrow, friday or "dec 20": "${f.value}" is none.`;
  }
  return null;
}

/** Whether a document has the tags a search asks for: its text's lines
 *  (none for a document with no markdown), and for the four automatic tags
 *  its `facts`, which a document whose making nobody recorded has none of.
 *  `records`: the person records of its sidecar, which a filter of a person
 *  reads. */
export function matchesTags(text: string, filters: TagFilter[], records: readonly PersonRecord[] = [], facts: DocFacts | null = null): boolean {
  if (filters.length === 0) return true;
  const lines = keyedLines(text);
  const filed = filedPeople(records);
  return filters.every((f) => {
    if (autoKindNamed(f.name)) return factsHold(facts, f);
    const held = lines.find((l) => same(l.key, f.name))?.value ?? null;
    return valueHolds(held, f, held === null ? undefined : filed.get(foldName(held)));
  });
}

/* ---------- The automatic tags ----------
   Every document's four, from the file list: never a line, never written.
   A file's row says when it was made and by whom (`made`, `madeBy`, kept
   by the domain from its first write) and when its text last changed and
   by whom (`mtime`, `by`; a rename or a move is no change). A document is
   its markdown and its html: made when the first of them was, changed when
   the last was. Held to verify-harness/tags-fixture.json with the iPhone
   and the engine: change all three. */

/** When a document was made and last changed, and by whom (member ids or
 *  agents'). Null where nothing says: a file made before the domain kept
 *  its making. */
export type DocFacts = { created: number | null; createdBy: string | null; edited: number | null; editedBy: string | null };

/** One file of a document, as the file list's row says. */
export type FileFacts = { made?: number | null; madeBy?: string | null; mtime?: number | null; by?: string | null };

/** A document's facts from its files: made by whoever made the first of
 *  them, changed by whoever changed the last; of two at once, the first. */
export function factsOf(files: readonly FileFacts[]): DocFacts {
  let made: FileFacts | null = null;
  let changed: FileFacts | null = null;
  for (const f of files) {
    if (f.made != null && (made === null || f.made < made.made!)) made = f;
    if (f.mtime != null && (changed === null || f.mtime > changed.mtime!)) changed = f;
  }
  return {
    created: made?.made ?? null,
    createdBy: made?.madeBy ?? null,
    edited: changed?.mtime ?? null,
    editedBy: changed?.by ?? null,
  };
}

/** Whether a document's facts hold a filter of an automatic tag. Created
 *  and Edited compare a time with the whole day the filter names, where
 *  its asker is (`span`); Created by and Edited by are a person, held as a
 *  filter of a person tag holds a line. */
export function factsHold(facts: DocFacts | null, f: TagFilter): boolean {
  const kind = autoKindNamed(f.name);
  if (!kind || !facts) return false;
  if (kind === "createdBy" || kind === "editedBy") {
    const by = kind === "createdBy" ? facts.createdBy : facts.editedBy;
    return valueHolds(by, f, by ?? undefined);
  }
  const at = kind === "created" ? facts.created : facts.edited;
  if (at === null) return false;
  if (f.value === null) return f.op === undefined;
  if (!f.span) return false;
  const [start, next] = f.span;
  switch (f.op) {
    case undefined:
      return at >= start && at < next;
    case "!=":
      return at < start || at >= next;
    case "<":
      return at < start;
    case "<=":
      return at < next;
    case ">":
      return at >= next;
    case ">=":
      return at >= start;
  }
}

/** The filters with the span of each day Created or Edited is compared
 *  with: `spanOf` says when a day begins and the next does where the asker
 *  is. A value that is no day gets none, and finds nothing. */
export function withSpans(filters: TagFilter[], spanOf: (day: Day) => [number, number]): TagFilter[] {
  return filters.map((f) => {
    const kind = autoKindNamed(f.name);
    if ((kind !== "created" && kind !== "edited") || f.value === null) return f;
    const day = dayOfIso(f.value);
    return day ? { ...f, span: spanOf(day) } : f;
  });
}

/** When a day begins and the next does on this device's clock, in ms. */
export const localSpan = (day: Day): [number, number] => [
  new Date(day.year, day.month - 1, day.day).getTime(),
  new Date(day.year, day.month - 1, day.day + 1).getTime(),
];

/* ---------- People in tags ----------
   A person tag's line holds a name and nothing else, `owner: Maya Chen`:
   who it means is the note's person record for that name, the one a
   mention of them has (src/docPeople.ts). A save keeps the record as it
   keeps a mention's (`personTagMentions`), and somebody put in a person tag
   is told (`newlyTagged`), as somebody mentioned is. Held to
   verify-harness/tags-fixture.json with the engine, which counts what a
   Mac or an iPhone syncs (engine/src/cloud/tags.rs): change both. */

/** A note's person tag that holds a name: the tag, as the list spells its
 *  name, and the name. */
export type PersonLine = { tag: string; name: string };

/** The note's person tags that hold a name, in the list's order. */
export function personLines(text: string, list: readonly TagDef[]): PersonLine[] {
  return noteTags(text, list.filter((d) => d.kind === "person")).map((t) => ({ tag: t.name, name: t.value }));
}

/** What a save hands `peopleForSidecar` beside a document's comments: each
 *  person tag's name, as a mention of it, so the sidecar keeps the record
 *  that name is filed under, or makes one for a name exactly one person
 *  here has. */
export const personTagMentions = (text: string, list: readonly TagDef[]): string[] =>
  personLines(text, list).map((l) => `@${l.name}`);

/** Records by the name they are filed under; of two for one name, the first. */
function filedPeople(records: readonly PersonRecord[]): Map<string, string> {
  const filed = new Map<string, string>();
  for (const r of records) if (!filed.has(r.id)) filed.set(r.id, r.member);
  return filed;
}

/** Whom a note's person tags name: each tag, as the list spells it, to the
 *  member id of the record its name is filed under. A name no record holds
 *  names nobody; a document with no markdown (null) has no tags. */
export function taggedPeople(md: string | null, list: readonly TagDef[], records: readonly PersonRecord[]): Map<string, string> {
  const out = new Map<string, string>();
  if (md === null) return out;
  const filed = filedPeople(records);
  for (const line of personLines(md, list)) {
    const member = filed.get(foldName(line.name));
    if (member !== undefined) out.set(line.tag, member);
  }
  return out;
}

/** Whom a change newly puts in a person tag: each tag whose person `after`
 *  names and `before` did not, with that person, in the order of `after`.
 *  Taken out of one, nobody is told. */
export function newlyTagged(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): { tag: string; person: string }[] {
  return [...after].filter(([tag, person]) => before.get(tag) !== person).map(([tag, person]) => ({ tag, person }));
}

/** The filters with whom each of a person tag asks for: `me`, whatever its
 *  case, is the asker (`me`, null when there is none); a name is the person
 *  who has it, when exactly one person here does, somebody removed
 *  counted, since their name still filters. The value is then spelled as
 *  that person's name is. Any other is left to be held to its words.
 *  Created by and Edited by are asked the same, and can also name one of
 *  `bots`, the agents and the integrations, which make and change documents
 *  and are put in no tag. */
export function personFilters(
  filters: TagFilter[],
  list: readonly TagDef[],
  people: readonly Person[],
  me: Person | null,
  bots: readonly Person[] = [],
): TagFilter[] {
  return filters.map((f) => {
    const kind = f.value === null ? undefined : tagNamed(f.name, list)?.kind;
    if (kind !== "person" && kind !== "createdBy" && kind !== "editedBy") return f;
    const key = foldName(f.value!);
    const among = kind === "person" ? people : [...people, ...bots];
    const named = key === "me" && me ? [me] : among.filter((p) => foldName(p.name) === key);
    return named.length === 1 ? { ...f, value: named[0].name, person: named[0].id } : f;
  });
}
