// People mentioned in a document.
//
// A mention is an `@` and a person's name, in a note's text or in a comment
// on it: `@Maya Chen`. The `@` is kept so that anyone reading the text can
// tell a mention from a name: people, agents, other editors, a search. Whom
// it means is a record in the document's sidecar (`person`, src/metaFile.ts),
// filed under the name the text says, folded: the text says it, and the
// record only finds the person again after a rename, or when a second person
// takes the name. No member id is ever in the text.
//
// Pure string work, so it can be tested without an editor
// (verify-harness/people.test.mjs). The iPhone ports `foldName`,
// `mentionsIn` and `peopleForSidecar`, held to the same cases
// (verify-harness/people-fixture.json), and the rules its reader and its
// comment fields show people by (ios/DoklinKit/…/Markdown/Mentions.swift):
// change both. What a save of a note's text writes (`peopleToSave`) has no
// port: on the iPhone that is this code, in the editor's page. The engine
// has `mentionsIn` too, for its count of a document's mentions
// (engine/src/cloud/mentions.rs, held to the fixture's `find`): change it
// with them.

import type { EntityMeta, PersonRecord } from "./metaFile";

/** A person of the workspace, as its directory lists them. `gone`: removed,
 *  still the name on what they wrote, offered nowhere. An agent is no
 *  person: nothing here is handed one. */
export type Person = { id: string; name: string; gone: boolean };

/** A row of a directory, as much of it as says what it is
 *  (`DirectoryPerson`, src/cloud.ts, which the worker that imports this file
 *  cannot reach). */
export type DirectoryRow = { id: string; name: string; gone: boolean; person: string | null; workspaceAgent: boolean; integration: boolean };

/** Whether a row is a person, whom a mention can mean and something can be
 *  shared with: not an agent, and not an integration. */
export const isPerson = (row: Pick<DirectoryRow, "person" | "workspaceAgent" | "integration">): boolean =>
  row.person === null && !row.workspaceAgent && !row.integration;

const nameOnly = ({ id, name, gone }: DirectoryRow): Person => ({ id, name, gone });

/** The people of a directory, for mentions. */
export const peopleOf = (directory: DirectoryRow[]): Person[] => directory.filter(isPerson).map(nameOnly);

/** The agents and the integrations of a directory: whom Created by and
 *  Edited by can name beside the people (`personFilters`, src/tags.ts). */
export const botsOf = (directory: DirectoryRow[]): Person[] => directory.filter((row) => !isPerson(row)).map(nameOnly);

/**
 * A name as a record is filed under it, and as two names are compared: its
 * ends trimmed, each run of spaces one space, and each character in lower
 * case on its own, never by its neighbours, so every port folds alike.
 */
export function foldName(name: string): string {
  let out = "";
  for (const ch of name.trim().replace(/\s+/g, " ")) out += ch.toLowerCase();
  return out;
}

/** Whether a comment that says `body` names an agent called that. Mirrors
 *  `names_agent` (engine/src/cloud/agent_tags.rs): change both. */
export const namesAgent = (body: string, agent: string): boolean => mentionsIn(body, [foldName(agent)]).length > 0;

/** The people a name typed by hand can mean: each folded name exactly one
 *  person here has, nobody removed counted. */
export function uniqueNames(people: Person[]): Map<string, Person> {
  const found = new Map<string, Person | null>();
  for (const person of people) {
    if (person.gone) continue;
    const key = foldName(person.name);
    if (key === "") continue;
    found.set(key, found.has(key) ? null : person);
  }
  const out = new Map<string, Person>();
  for (const [key, person] of found) if (person) out.set(key, person);
  return out;
}

/* ---------- Finding mentions in text ---------- */

/** A mention found in text: where its `@` is, where its name ends, and the
 *  name it says, folded. */
export type FoundMention = { at: number; end: number; name: string };

/** What an `@` may follow: a space, punctuation or a symbol. */
const BEFORE = /[\s\p{P}\p{S}]/u;
/** What a name may not run into. */
const WORD = /[\p{L}\p{N}]/u;
/** What a backslash escapes in markdown: ASCII punctuation. */
const ESCAPABLE = /[!-/:-@[-`{-~]/;
/** A space inside a name, as text may write it. Never a line's end. */
const isGap = (ch: string) => ch === " " || ch === "\t" || ch === " ";

/** The character at `i`, whole: both halves of a pair. */
const charAt = (text: string, i: number): string => String.fromCodePoint(text.codePointAt(i)!);

/** Whether an `@` at `at` of `text` stands apart from what is before it: at
 *  the start, or after a space, punctuation or a symbol, never inside a
 *  word (an email address stays one). The character before is read whole,
 *  both halves of a pair. The `@` list opens by this rule too (`atOpens`,
 *  src/atList.ts). */
export function standsApart(text: string, at: number): boolean {
  if (at <= 0) return true;
  const low = text.charCodeAt(at - 1);
  const paired = low >= 0xdc00 && low <= 0xdfff && at > 1;
  return BEFORE.test(paired ? text.slice(at - 2, at) : text[at - 1]);
}

/** Whether an `@` at `at` can start a mention: one that stands apart. A
 *  backslash before it is its escape. */
function opensAfter(text: string, at: number): boolean {
  return standsApart(text, at > 0 && text[at - 1] === "\\" ? at - 1 : at);
}

/** Where the folded `name` ends when the text says it from `from`; null
 *  when it does not, or runs on into a letter or a digit. */
function nameEnd(text: string, from: number, name: string): number | null {
  let i = from;
  let j = 0;
  while (j < name.length) {
    if (name[j] === " ") {
      let k = i;
      while (k < text.length && isGap(text[k])) k += 1;
      if (k === i) return null;
      i = k;
      j += 1;
      continue;
    }
    if (text[i] === "\\" && i + 1 < text.length && ESCAPABLE.test(text[i + 1])) i += 1;
    if (i >= text.length) return null;
    const ch = charAt(text, i);
    const low = ch.toLowerCase();
    if (!name.startsWith(low, j)) return null;
    i += ch.length;
    j += low.length;
  }
  return i < text.length && WORD.test(charAt(text, i)) ? null : i;
}

/**
 * The mentions `text` makes of `names` (folded): an `@` at the start or
 * after a space or punctuation, then one of the names in any case, then the
 * end or anything but a letter or a digit. Where two names fit, the longer
 * is the one meant. A backslash before punctuation is markdown's escape and
 * is read past, so a name is found as a note's file writes it.
 */
export function mentionsIn(text: string, names: Iterable<string>): FoundMention[] {
  const longestFirst = [...new Set(names)]
    .filter((n) => n !== "")
    .sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  const out: FoundMention[] = [];
  if (longestFirst.length === 0) return out;
  let i = 0;
  for (;;) {
    const at = text.indexOf("@", i);
    if (at < 0) break;
    i = at + 1;
    if (!opensAfter(text, at)) continue;
    for (const name of longestFirst) {
      const end = nameEnd(text, at + 1, name);
      if (end === null) continue;
      out.push({ at, end, name });
      i = end;
      break;
    }
  }
  return out;
}

/* ---------- What a save writes ---------- */

/** A mention as a save meets it: the name its words say and, when it is
 *  known whom it was made with (picked from the `@` list, or pasted from
 *  another note), that person. */
export type NoteMention = { name: string; member?: string };

/** What the save writes after each mention's `@`, in the same order (null:
 *  its words stay as they are), and the records the sidecar is to hold. */
export type SavedPeople = { names: (string | null)[]; records: PersonRecord[] };

/**
 * What a save writes for the mentions of a document, given the records it
 * was read with.
 *
 * 1. A mention picked from `@`, or pasted from another note, gets a record
 *    from the person it was made with.
 * 2. A mention that has a record keeps it, written as that person's name
 *    now.
 * 3. An `@` followed by a name that exactly one person here has (any case;
 *    nobody removed) and no record gets one. A name two people share, or
 *    nobody has, stays text.
 * 4. A record whose words are gone from the document is dropped.
 *
 * One record per name: of two people of one name, the first mentioned keeps
 * it.
 */
export function peopleToSave(mentions: NoteMention[], records: PersonRecord[], people: Person[]): SavedPeople {
  const byId = new Map(people.map((p) => [p.id, p]));
  const filed = new Map(records.map((r) => [r.id, r.member]));
  const unique = uniqueNames(people);
  const kept = new Map<string, string>();
  const names = mentions.map((mention): string | null => {
    const member = mention.member ?? filed.get(foldName(mention.name));
    if (member === undefined) return null;
    const name = byId.get(member)?.name || mention.name;
    const key = foldName(name);
    if (!kept.has(key)) kept.set(key, member);
    return name;
  });
  mentions.forEach((mention, i) => {
    if (names[i] !== null) return;
    const key = foldName(mention.name);
    const person = unique.get(key);
    if (person && !kept.has(key)) kept.set(key, person.id);
  });
  return { names, records: [...kept].map(([id, member]) => ({ id, member })) };
}

/**
 * The person records a document's sidecar is to hold: the ones its text
 * uses (`note`, as its editor said them) and one for each name a comment on
 * it mentions (`bodies`), found by the record there is (`records`), else by
 * a name exactly one person here has. A comment keeps the words it was
 * written with, so its record stays under them through a rename.
 *
 * `note` null is a write that is not of the text (a comment alone changed):
 * every record there is stays, since nothing here says which the text uses.
 */
export function peopleForSidecar(note: PersonRecord[] | null, bodies: string[], records: PersonRecord[], people: Person[]): PersonRecord[] {
  const kept = new Map<string, string>();
  for (const r of note ?? records) if (!kept.has(r.id)) kept.set(r.id, r.member);
  const filed = new Map(records.map((r) => [r.id, r.member]));
  const unique = uniqueNames(people);
  const names = new Set([...kept.keys(), ...filed.keys(), ...unique.keys()]);
  for (const body of bodies) {
    for (const found of mentionsIn(body, names)) {
      if (kept.has(found.name)) continue;
      const member = filed.get(found.name) ?? unique.get(found.name)?.id;
      if (member !== undefined) kept.set(found.name, member);
    }
  }
  return [...kept].map(([id, member]) => ({ id, member })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The same records, whatever their order. */
export function samePeople(a: PersonRecord[], b: PersonRecord[]): boolean {
  if (a.length !== b.length) return false;
  const have = new Map(a.map((r) => [r.id, r.member]));
  return b.every((r) => have.get(r.id) === r.member);
}

/* ---------- Whom a change newly mentions ----------
   A person is told of a mention once: when a change leaves the document
   mentioning them more often than it did. Moving a mention, or typing
   around one, changes no count. The count reads the document as its files
   hold it, with no editor: a Mac and an iPhone count in the engine
   (engine/src/cloud/mentions.rs), a browser and the worker here. Held to
   verify-harness/mentions-fixture.json: change both. */

/** How many documents one request says new mentions of
 *  (`POST /api/notifications/mentions`), and how many a pass of the engine
 *  tells of: past that it is a bulk change made outside the app, which pages
 *  nobody. The engine parses it from here (engine/build.rs). */
export const MENTION_DOCS = 20;

/**
 * A note's markdown with its code taken out, which is where the editor
 * reads no mention: every line of a fenced block is an empty line, and
 * every code span one space.
 *
 * A fence opens on a line that begins, after at most three spaces, with
 * three or more backticks (and no backtick after them) or tildes. It closes
 * on a line that begins the same way with at least as many, and nothing but
 * spaces after; one that never closes runs to the end. A code span is a run
 * of backticks to the next run of exactly as many, with no empty line
 * between. A backslash takes the character after it with it, so `\`` opens
 * nothing.
 */
export function proseOf(md: string): string {
  const lines = md.split("\n");
  let fence: { mark: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let at = 0;
    while (at < 3 && line[at] === " ") at += 1;
    const mark = line[at];
    let run = at;
    if (mark === "`" || mark === "~") while (line[run] === mark) run += 1;
    const length = run - at;
    if (fence) {
      if (mark === fence.mark && length >= fence.length && isBlank(line.slice(run))) fence = null;
      lines[i] = "";
    } else if (length >= 3 && (mark === "~" || !line.includes("`", run))) {
      fence = { mark, length };
      lines[i] = "";
    }
  }
  const text = lines.join("\n");
  // Copied a run at a time, up to the next backslash or backtick: a note
  // is mostly prose, and copying it a character at a time was most of what
  // reading a long one cost.
  const special = /[\\`]/g;
  let out = "";
  let i = 0;
  while (i < text.length) {
    special.lastIndex = i;
    const next = special.exec(text);
    if (!next) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, next.index);
    i = next.index;
    if (text[i] === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    let end = i;
    while (text[end] === "`") end += 1;
    const close = spanEnd(text, end, end - i);
    out += close === null ? text.slice(i, end) : " ";
    i = close ?? end;
  }
  return out;
}

/** Only spaces, tabs and a carriage return. */
const isBlank = (s: string): boolean => /^[ \t\r]*$/.test(s);

/** Where a code span opened with `length` backticks ends when its text
 *  starts at `from`: past the next run of exactly as many. Null when an
 *  empty line or the end comes first. */
function spanEnd(text: string, from: number, length: number): number | null {
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") {
      const next = text.indexOf("\n", i + 1);
      if (isBlank(text.slice(i + 1, next < 0 ? text.length : next))) return null;
    } else if (ch === "`") {
      let end = i;
      while (text[end] === "`") end += 1;
      if (end - i === length) return end;
      i = end;
      continue;
    }
    i += 1;
  }
  return null;
}

/**
 * How many times a document mentions each person, by member id: over its
 * markdown outside code (`md`, null for a document that has none: an html
 * page's own text holds no mentions) and over every comment on it
 * (`bodies`). Only a name the document's records hold is counted, which is
 * every mention once a save has written it.
 */
export function mentionCounts(md: string | null, bodies: readonly string[], records: readonly PersonRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  const meant = new Map<string, string>();
  for (const r of records) if (!meant.has(r.id)) meant.set(r.id, r.member);
  if (meant.size === 0) return counts;
  for (const text of md === null ? bodies : [proseOf(md), ...bodies]) {
    for (const found of mentionsIn(text, meant.keys())) {
      const member = meant.get(found.name)!;
      counts.set(member, (counts.get(member) ?? 0) + 1);
    }
  }
  return counts;
}

/** The count of a document as its files hold it: its markdown (null: it has
 *  none) and its sidecar's records and comments. */
export function countsOf(md: string | null, meta: Pick<EntityMeta, "people" | "mthreads" | "hthreads">): Map<string, number> {
  const bodies = [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body));
  return mentionCounts(md, bodies, meta.people);
}

/** The people `after` mentions more often than `before` did, in the order
 *  of their ids: whom the change is to tell. */
export function newlyMentioned(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): string[] {
  return [...after]
    .filter(([member, count]) => count > (before.get(member) ?? 0))
    .map(([member]) => member)
    .sort();
}

/* ---------- A mention on screen ---------- */

/** The names a document's mentions are found by, each with whom it means:
 *  its records, then every name exactly one person here has. */
export function namesMeant(records: PersonRecord[], people: Person[]): Map<string, string> {
  const out = new Map(records.map((r) => [r.id, r.member]));
  for (const [key, person] of uniqueNames(people)) if (!out.has(key)) out.set(key, person.id);
  return out;
}

/** What a mention of `member`, written as `name`, shows: the person's name
 *  now, and whether they were removed (their pill is grey). Somebody the
 *  directory does not list yet shows as written. */
export function shownPerson(member: string, name: string, people: Person[] | null): { name: string; gone: boolean } {
  const person = people?.find((p) => p.id === member);
  return { name: person?.name || name, gone: person?.gone === true };
}

/** A run of text as its mentions show: the text between them, and each
 *  mention with its person, or with the agent it tags. What a comment's body
 *  is drawn from. */
export type TextPart = { text: string } | { person: string; name: string; gone: boolean } | { agent: string; name: string };

/** `agents`: the ones a tag here calls (`taggable`, src/docAgents.ts), whose
 *  names no person has. */
export function mentionParts(text: string, records: PersonRecord[], people: Person[], agents: Person[] = []): TextPart[] {
  const meant = namesMeant(records, people);
  const called = new Map(agents.map((agent) => [foldName(agent.name), agent]));
  const parts: TextPart[] = [];
  let from = 0;
  for (const found of mentionsIn(text, [...meant.keys(), ...called.keys()])) {
    if (found.at > from) parts.push({ text: text.slice(from, found.at) });
    const member = meant.get(found.name);
    const agent = called.get(found.name);
    if (member !== undefined) parts.push({ person: member, ...shownPerson(member, text.slice(found.at + 1, found.end), people) });
    else if (agent) parts.push({ agent: agent.id, name: agent.name });
    from = found.end;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

/* ---------- The list `@` opens ---------- */

/** Whether `person` can open a note whose readers are `readers`: their
 *  member ids, null when everyone in the workspace can (Library). */
export const canOpen = (person: Person, readers: ReadonlySet<string> | null): boolean =>
  readers === null || readers.has(person.id);

/**
 * The people the `@` list offers for `query`: those who can open the note
 * first, then everyone else; within each, names that start with it, then a
 * word of the name that does, then names that hold it, in the order of the
 * alphabet. Never somebody removed.
 */
export function peopleFor(query: string, people: Person[], readers: ReadonlySet<string> | null): { person: Person; opens: boolean }[] {
  const q = foldName(query);
  const tier = (name: string): number => {
    if (q === "" || name.startsWith(q)) return 0;
    if (name.split(/[\s\-_.,;:()[\]]+/).some((w) => w.startsWith(q))) return 1;
    return name.includes(q) ? 2 : -1;
  };
  return people
    .filter((p) => !p.gone)
    .map((person) => ({ person, opens: canOpen(person, readers), n: foldName(person.name) }))
    .map((r) => ({ ...r, t: tier(r.n) }))
    .filter((r) => r.n !== "" && r.t >= 0)
    .sort((a, b) => Number(b.opens) - Number(a.opens) || a.t - b.t || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0) || (a.person.id < b.person.id ? -1 : 1))
    .map(({ person, opens }) => ({ person, opens }));
}

/** What picking somebody who cannot open the note tells the author. The
 *  mention is written either way; until the note is shared with them they
 *  are told nothing. */
export const cannotOpenNotice = (person: Person): string => `${person.name} can't open this. Share it?`;

/** What picking a second person of a name the document already mentions
 *  tells the author: a document tells one person of a name. */
export const sameNameNotice = (person: Person): string =>
  `This already mentions another ${person.name}. A mention goes by its name, so this one means them too.`;
