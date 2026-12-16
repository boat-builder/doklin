// The workspace's tag list as the worker reads and changes it, the filters
// a search or a listing narrows by, and the check an agent's write passes.
// The rules themselves are src/tags.ts, which the app and the iPhone keep
// too.
//
// The list is Library's (`sections.tags`, files.ts). Every caller reads the
// same list, whichever section their write or their search is in, and a
// change of it is a change of Library, over the list as it is then: two
// changes of one tag at once, and the second is made again over the first,
// as when a device's change lands (engine/src/cloud/tags.rs).
//
// A note's write is held to the list only where it changes a tag's line,
// compared with the text as it is stored: a body edit never fails over a
// value somebody removed later.

import type { Auth } from "./auth";
import { Refusal, commit, type Committed } from "./commit";
import type { Env } from "./env";
import { listDirectory } from "./members";
import { sharedEnv } from "./spaces";
import type { DirectoryEntry } from "./wire";
import { openWorkspace } from "./workspace";
import { dayNamed, dayOfIso, isoDay, type Day } from "../../src/docDates";
import { foldName, type Person } from "../../src/docPeople";
import {
  comparesDays,
  filterProblem,
  isAutoTag,
  keyedLines,
  personFilters,
  quoteValue,
  tagNamed,
  withSpans,
  type TagCompare,
  type TagDef,
  type TagFilter,
} from "../../src/tags";

/** Tags one search or listing narrows by, at most: each is a condition the
 *  index is asked about. */
const MAX_FILTERS = 8;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The workspace's tags, in order — none when the domain holds no
 *  workspace yet. */
export async function readTagList(env: Env): Promise<TagDef[]> {
  const ws = await openWorkspace(sharedEnv(env));
  return ws?.tags ?? [];
}

/**
 * Change the list: `change` is handed it as Library has it now, and answers what it becomes and what to say — or a Refusal,
 * and nothing is written. Signed `by`; `dryRun` checks and writes nothing.
 */
export function changeTagList<T>(
  env: Env,
  by: string,
  change: (tags: TagDef[]) => { tags: TagDef[]; value: T } | Refusal,
  dryRun = false,
): Promise<Committed<T> | Refusal> {
  return commit(
    sharedEnv(env),
    by,
    async (tx) => {
      const now = [...(tx.tags ?? [])];
      const done = change(now);
      if (done instanceof Refusal) return done;
      if (JSON.stringify(done.tags) !== JSON.stringify(now)) {
        tx.tags = done.tags;
        tx.touch();
      }
      return done.value;
    },
    { dryRun },
  );
}

/**
 * The tags a request narrows by: each `key` parameter is `name:value`, or a
 * bare `name` for a note that has the tag with any value. The value may
 * start with how it compares, `name:<=2026-12-20` or `name:!=Done`
 * (src/tags.ts, `TagCompare`). A name never holds a colon, so the first one
 * splits it.
 */
export function filtersOf(params: URLSearchParams, key: "where" | "tag"): TagFilter[] | Refusal {
  const out: TagFilter[] = [];
  for (const raw of params.getAll(key)) {
    const colon = raw.indexOf(":");
    const name = (colon === -1 ? raw : raw.slice(0, colon)).trim();
    const typed = colon === -1 ? null : raw.slice(colon + 1).trim();
    const m = typed === null ? null : /^(<=|>=|!=|<|>)?\s*(.*)$/s.exec(typed)!;
    const value = m ? m[2].trim() : null;
    if (name === "" || value === "") {
      return new Refusal(400, `${key} is a tag and its value, as status:Doing — or a tag's name alone, for any value`);
    }
    out.push(m?.[1] ? { name, value, op: m[1] as TagCompare } : { name, value });
  }
  if (out.length > MAX_FILTERS) return new Refusal(400, `narrow by ${MAX_FILTERS} tags at most`);
  return out;
}

/** The day a caller says it is where it is (its own `2026-12-20`), else
 *  the domain's, in UTC: what day words are read on. */
export function todaySaid(said: unknown): Day {
  const day = typeof said === "string" ? dayOfIso(said) : null;
  if (day) return day;
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() };
}

/** A request's `today=` (`todaySaid`). */
export const todayOf = (params: URLSearchParams): Day => todaySaid(params.get("today"));

/** Filters as the list spells them, or why one names no tag — the list's,
 *  or one of the four every document has. A value the list doesn't have is
 *  still asked for: a note can hold one. A day is read on `today` from any
 *  words a person types (src/docDates.ts, `dayNamed`), and a filter that
 *  asks for nothing a note can hold (`filterProblem`) is refused. */
export function listedFilters(filters: readonly TagFilter[], list: readonly TagDef[], today: Day): TagFilter[] | Refusal {
  const out: TagFilter[] = [];
  for (const f of filters) {
    const def = tagNamed(f.name, list);
    if (!def) return noSuchTag(f.name, list);
    let value = f.value;
    if (value !== null && comparesDays(def)) {
      const day = dayNamed(value, today);
      if (day) value = isoDay(day);
    } else if (value !== null) {
      value = def.values.find((v) => same(v, value!)) ?? value;
    }
    const filter: TagFilter = f.op ? { name: def.name, value, op: f.op } : { name: def.name, value };
    const wrong = filterProblem(def, filter);
    if (wrong) return new Refusal(400, wrong, { code: "where" });
    out.push(filter);
  }
  return out;
}

/** The people of the directory, removed ones too: no agent of either kind. */
export const peopleOf = (directory: readonly DirectoryEntry[]): Person[] =>
  directory.filter((e) => e.person === undefined && !e.workspaceAgent).map((e) => ({ id: e.id, name: e.name, gone: e.gone === true }));

/** The kinds of tag whose filters name somebody. */
const NAMES_SOMEBODY = new Set(["person", "createdBy", "editedBy"]);

/**
 * The filters with whom each of a person tag, Created by or Edited by asks
 * for (`personFilters`, src/tags.ts): `me` is the caller's person — a
 * personal agent's is the person it belongs to, and a workspace agent,
 * nobody's, has none — and a name the person who alone has it, or for
 * Created by and Edited by, the agent. The directory is read only when a
 * filter names somebody.
 */
export async function withPersons(env: Env, auth: Auth, filters: TagFilter[], list: readonly TagDef[]): Promise<TagFilter[]> {
  if (!filters.some((f) => f.value !== null && NAMES_SOMEBODY.has(tagNamed(f.name, list)?.kind ?? ""))) return filters;
  const directory = (await listDirectory(env)) ?? [];
  const people = peopleOf(directory);
  const agents = directory.filter((e) => e.person !== undefined || e.workspaceAgent).map((e) => ({ id: e.id, name: e.name, gone: false }));
  const me = auth.agent?.workspace ? null : (people.find((p) => p.id === auth.memberId) ?? null);
  return personFilters(filters, list, people, me, agents);
}

/**
 * When a day begins and the next one does, in ms, where a caller says it is
 * (`zone=`, a time zone's name, as Asia/Kolkata): what Created and Edited
 * are compared with (`withSpans`, src/tags.ts). In UTC for a caller that
 * says none, or one this runtime doesn't know.
 */
export function spanIn(zone: string | null): (day: Day) => [number, number] {
  let parts: Intl.DateTimeFormat | null = null;
  try {
    if (zone) {
      parts = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      });
    }
  } catch {
    parts = null;
  }
  // How far ahead of UTC the zone's clock is at `ms`.
  const ahead = (fmt: Intl.DateTimeFormat, ms: number): number => {
    const p: Record<string, number> = {};
    for (const part of fmt.formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  };
  const start = (year: number, month: number, day: number): number => {
    const utc = Date.UTC(year, month - 1, day);
    if (!parts) return utc;
    // The zone's offset at its midnight: guessed at UTC's, then at the guess.
    return utc - ahead(parts, utc - ahead(parts, utc));
  };
  return (d) => [start(d.year, d.month, d.day), start(d.year, d.month, d.day + 1)];
}

/** A request's filters as a search or a listing asks them: whom each names
 *  found (`withPersons`), and each day of Created or Edited spanned where
 *  the caller is (`spanIn`, from `zone=`). */
export async function readyFilters(env: Env, auth: Auth, params: URLSearchParams, filters: TagFilter[], list: readonly TagDef[]): Promise<TagFilter[]> {
  return withSpans(await withPersons(env, auth, filters, list), spanIn(params.get("zone")));
}

/** Names, a list's worth: the first 20, and how many more. */
const someOf = (names: readonly string[]): string =>
  names.length > 20 ? `${names.slice(0, 20).join(", ")} and ${names.length - 20} more` : orList(names);

/**
 * Why a person tag can't hold `name`, or null. It holds a person of this
 * workspace by the name they have, which nobody else here has — or a name
 * the note's records already file (`filed`, folded), which a renamed
 * person's old name is until the note is saved in Doklin. `directory`: the
 * workspace's people and agents.
 */
export function personRefusal(def: TagDef, name: string, directory: readonly DirectoryEntry[], filed: ReadonlySet<string>): Refusal | null {
  const key = foldName(name);
  if (filed.has(key)) return null;
  const people = peopleOf(directory);
  const here = people.filter((p) => !p.gone && foldName(p.name) === key);
  if (here.length === 1) return null;
  const named = directory.find((e) => foldName(e.name) === key);
  const why =
    here.length > 1
      ? `${here.length} people here are called ${here[0].name}, so the name alone can't say which — a person picks them in Doklin`
      : key === "me"
        ? `"me" is no name — doklin tag writes your person's name for ${def.name}=me`
        : named && (named.person !== undefined || named.workspaceAgent)
          ? `${named.name} is an agent, and a person tag holds a person`
          : named?.gone
            ? `${named.name} is no longer in this workspace`
            : `nobody here is called "${name}"`;
  const names = people.filter((p) => !p.gone).map((p) => p.name);
  return new Refusal(400, `${def.name} takes a person of this workspace, by name: ${why} (the people are ${someOf(names)})`, {
    code: "tag_value",
    tag: def.name,
    kind: "person",
    people: names,
  });
}

/**
 * Whether an agent's new text of a note names people its person tags can
 * hold (`personRefusal`): only a line the write adds or changes is checked.
 * The directory is read only when one is.
 */
export async function peopleKept(
  before: string,
  after: string,
  list: readonly TagDef[],
  directory: () => Promise<DirectoryEntry[] | null>,
  filed: ReadonlySet<string>,
): Promise<Refusal | null> {
  const was = keyedLines(before);
  const now = keyedLines(after);
  for (const def of list) {
    if (def.kind !== "person") continue;
    const line = now.find((l) => same(l.key, def.name));
    if (!line || line.value === null) continue;
    const old = was.find((l) => same(l.key, def.name));
    if (old && old.key === line.key && old.value === line.value) continue;
    const listed = await directory();
    if (listed === null) return new Refusal(503, "the domain's database isn't answering — try again in a moment");
    const wrong = personRefusal(def, line.value, listed, filed);
    if (wrong) return wrong;
  }
  return null;
}

export function noSuchTag(name: string, list: readonly TagDef[]): Refusal {
  const known = list.map((d) => d.name);
  return new Refusal(
    400,
    known.length === 0
      ? "this workspace has no tags yet — people make them in Doklin's Settings, and doklin tags add makes one (ask the person you work for first)"
      : `there is no tag called "${name}" — the tags are ${orList(known)} (doklin tags lists their values)`,
    { code: "no_tag", tags: known },
  );
}

const orList = (items: readonly string[]): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;

/** Why a tag can't be set to a value, or null: the list doesn't have it, a
 *  date tag's value is no day written 2026-12-20, or the tag is one only
 *  Doklin sets. A person tag's is held to the directory (`personRefusal`). */
export function valueRefusal(def: TagDef, value: string): Refusal | null {
  if (isAutoTag(def)) {
    return new Refusal(400, `${def.name} is kept by Doklin itself, from the document's changes: nobody sets it`, { code: "tag_value", tag: def.name });
  }
  if (def.kind === "date") {
    if (dayOfIso(value)) return null;
    return new Refusal(
      400,
      `${def.name} takes a day, written as 2026-12-20, not "${value}" — doklin tag also takes today, tomorrow, friday or "dec 20" and writes the day`,
      { code: "tag_value", tag: def.name, kind: "date" },
    );
  }
  if (def.kind === "person") return null;
  if (def.values.some((v) => same(v, value))) return null;
  return new Refusal(
    400,
    `${def.name} takes ${orList(def.values)}, not "${value}" — use one of those, or add it first with doklin tags add ${quoteArg(def.name)} ${quoteArg(value)} (ask the person you work for if you aren't sure)`,
    { code: "tag_value", tag: def.name, values: def.values },
  );
}

/** A word as a shell takes it whole. */
const quoteArg = (word: string): string => (/^[\p{L}\p{N}_.:-]+$/u.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`);

/**
 * Whether an agent's new text of a note keeps to the list. Only a listed
 * tag's line that the write adds or changes is checked: it must be one
 * value, and one of the tag's. A line left exactly as it was passes,
 * whatever it holds.
 */
export function tagsKept(before: string, after: string, list: readonly TagDef[]): Refusal | null {
  const was = keyedLines(before);
  const now = keyedLines(after);
  for (const def of list) {
    // The four automatic tags are no lines: a line of that name is the
    // note's own.
    if (isAutoTag(def)) continue;
    const line = now.find((l) => same(l.key, def.name));
    if (!line) continue;
    const old = was.find((l) => same(l.key, def.name));
    if (old && old.key === line.key && old.value === line.value) continue;
    if (line.value === null) {
      const example = def.kind === "date" ? "2026-12-20" : def.kind === "person" ? "Maya Chen" : quoteValue(def.values[0]);
      const which = def.kind === "date" ? "a day" : def.kind === "person" ? "a person's name" : orList(def.values);
      return new Refusal(400, `${def.name} takes one value — write its line as "${def.name}: ${example}", with ${which}`, {
        code: "tag_value",
        tag: def.name,
        ...(def.kind ? { kind: def.kind } : { values: def.values }),
      });
    }
    const wrong = valueRefusal(def, line.value);
    if (wrong) return wrong;
  }
  return null;
}
