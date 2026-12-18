// People an agent mentions.
//
// An agent mentions somebody as anyone typing does: an `@` and the person's
// name, in a note's text or in a comment. It never sees a sidecar or an id,
// so the worker does for it what the app's save does for a person
// (src/docPeople.ts):
//
//   · a name exactly one person here has gets its record, filed under the
//     words the text says, and a name that has a record keeps it;
//   · a record neither the text, a comment nor a person tag's line uses any
//     more is dropped;
//   · whoever the write leaves mentioned more often than they were is told
//     (notifications.ts), the agent's own person among them, and so is
//     whoever it puts in a person tag (src/tags.ts, `newlyTagged`).
//
// The text is stored as the agent wrote it: a mention's words follow a
// rename when somebody next saves the note in the app.
//
// The write's answer says whom what was written mentions (`mentions`), who
// of them is new (`newMentions`), and each `@` and name that is nobody's
// mention, with why (`notMentions`): a name two people have, somebody
// removed, an agent.

import type { DirectoryEntry } from "./wire";
import {
  countsOf,
  foldName,
  mentionsIn,
  newlyMentioned,
  peopleForSidecar,
  proseOf,
  uniqueNames,
  type Person,
} from "../../src/docPeople";
import type { EntityMeta, PersonRecord } from "../../src/metaFile";
import { newlyTagged, personTagMentions, taggedPeople, type TagDef } from "../../src/tags";
import type { Tagged } from "./notifications";

/** A document as its mentions are read: its markdown (null: it has none)
 *  and its sidecar. */
export type Said = { md: string | null; meta: EntityMeta };

/** What a write's answer says of the people it mentions; nothing of it when
 *  what was written has no `@` and a name in it. */
export type MentionsAnswer = {
  mentions?: string[];
  newMentions?: string[];
  notMentions?: { name: string; why: string }[];
};

export type PeopleWritten = {
  /** The person records the sidecar is to hold. */
  records: PersonRecord[];
  /** Whom the write newly mentions, by member id: who is to be told. */
  told: string[];
  /** Whom it newly puts in a person tag, and which. */
  tagged: Tagged[];
  answer: MentionsAnswer;
};

const bodiesOf = (meta: EntityMeta): string[] => [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body));

/** What a document said of people before a write changes it: its count of
 *  mentions, the records it had, and whom its person tags (of `list`, the
 *  workspace's tags) named. */
export type Before = { counts: Map<string, number>; records: PersonRecord[]; tagged: Map<string, string> };

export const mentionsBefore = (was: Said, list: readonly TagDef[]): Before => ({
  counts: countsOf(was.md, was.meta),
  records: [...was.meta.people],
  tagged: taggedPeople(was.md, list, was.meta.people),
});

/** A row of the directory that is a person, not an agent of either kind. */
const isPerson = (entry: DirectoryEntry): boolean => entry.person === undefined && !entry.workspaceAgent;

/** Why an `@` and each of these names (folded) mentions nobody, for the
 *  names `meant` does not hold. */
function whyNot(directory: readonly DirectoryEntry[], meant: ReadonlyMap<string, string>): Map<string, string> {
  const here = new Map<string, DirectoryEntry[]>();
  const other = new Map<string, string>();
  for (const entry of directory) {
    const key = foldName(entry.name);
    if (key === "" || meant.has(key)) continue;
    if (!isPerson(entry)) other.set(key, `${entry.name} is an agent, and only a person is mentioned.`);
    else if (entry.gone) other.set(key, `${entry.name} is no longer in this workspace.`);
    else here.set(key, [...(here.get(key) ?? []), entry]);
  }
  const why = new Map<string, string>();
  for (const [key, sentence] of other) if (!here.has(key)) why.set(key, sentence);
  for (const [key, same] of here) {
    if (same.length > 1) why.set(key, `${same.length} people here are called ${same[0].name}, so the name alone mentions nobody.`);
  }
  return why;
}

/**
 * What a write that leaves a document saying `now` does about the people it
 * mentions, given the document as it was (`mentionsBefore`). `written` is
 * the text the write itself wrote, as mentions are read in it: a note's
 * prose, or a comment's body. `now.meta.people` is not read: the records
 * are what this answers.
 *
 * A person tag's name is kept as a mention of it is (`personTagMentions`),
 * of the tags of `list`.
 *
 * The directory is read only when something has an `@` in it, or a person
 * tag a name. When it cannot be, the records stay as they were and nobody
 * is told.
 */
export async function peopleWritten(
  directory: () => Promise<DirectoryEntry[] | null>,
  before: Before,
  now: Said,
  written: string,
  list: readonly TagDef[],
): Promise<PeopleWritten> {
  const texts = [
    ...(now.md === null ? [] : [proseOf(now.md), ...personTagMentions(now.md, list)]),
    ...bodiesOf(now.meta),
  ];
  if (!texts.some((text) => text.includes("@"))) return { records: [], told: [], tagged: [], answer: {} };
  const listed = await directory();
  if (listed === null) return { records: [...before.records], told: [], tagged: [], answer: {} };
  const people: Person[] = listed.filter(isPerson).map((e) => ({ id: e.id, name: e.name, gone: e.gone === true }));
  const records = peopleForSidecar([], texts, [...before.records], people);
  const told = newlyMentioned(before.counts, countsOf(now.md, { ...now.meta, people: records }));
  const tagged = newlyTagged(before.tagged, taggedPeople(now.md, list, records));

  const meant = new Map(records.map((r) => [r.id, r.member]));
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const why = whyNot(listed, meant);
  const mentions: string[] = [];
  const newMentions: string[] = [];
  const notMentions: { name: string; why: string }[] = [];
  for (const found of mentionsIn(written, [...meant.keys(), ...why.keys()])) {
    const words = written.slice(found.at + 1, found.end);
    const member = meant.get(found.name);
    if (member === undefined) {
      if (!notMentions.some((n) => foldName(n.name) === found.name)) notMentions.push({ name: words, why: why.get(found.name) ?? "" });
      continue;
    }
    const name = nameOf.get(member) || words;
    if (!mentions.includes(name)) mentions.push(name);
    if (told.includes(member) && !newMentions.includes(name)) newMentions.push(name);
  }
  return {
    records,
    told,
    tagged,
    answer: {
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(newMentions.length > 0 ? { newMentions } : {}),
      ...(notMentions.length > 0 ? { notMentions } : {}),
    },
  };
}

/* ---------- A comment on a Drive file ----------
   A Drive file has no sidecar: whom a comment's names mean is the comment's
   own (`drive_comments.people`, driveComments.ts). What an app's `@` list
   picked comes with it; a name typed by hand means the one person who has
   it (`uniqueNames`); an agent types every name. */

/** A name a comment says after an `@` (folded), and the person it means. */
export type MeantName = { name: string; id: string };

export type CommentPeople = {
  /** Whom its names mean, in the order it first says them: what is kept with it. */
  records: MeantName[];
  /** The people it mentions, by member id: whom it may tell. */
  mentioned: string[];
  /** What the write's answer says, once it is known who was told. */
  answer: (told: readonly string[]) => MentionsAnswer;
};

const NOBODY: CommentPeople = { records: [], mentioned: [], answer: () => ({}) };

/**
 * Whom a comment on a Drive file mentions: `picked` are the people an app's
 * `@` list picked, by the name it wrote for each, and every other name is
 * a name exactly one person here has. Only a person is mentioned, never an
 * agent, and never somebody removed. The directory is read only for a
 * comment with an `@` in it; when it cannot be, the comment mentions nobody.
 */
export async function commentPeople(
  directory: () => Promise<DirectoryEntry[] | null>,
  body: string,
  picked: readonly MeantName[],
): Promise<CommentPeople> {
  if (!body.includes("@")) return NOBODY;
  const listed = await directory();
  if (listed === null) return NOBODY;
  const people: Person[] = listed.filter(isPerson).map((e) => ({ id: e.id, name: e.name, gone: e.gone === true }));
  const here = new Map(people.filter((p) => !p.gone).map((p) => [p.id, p]));
  const meant = new Map<string, string>();
  for (const p of picked) {
    const key = foldName(p.name);
    if (key !== "" && here.has(p.id) && !meant.has(key)) meant.set(key, p.id);
  }
  for (const [key, person] of uniqueNames(people)) if (!meant.has(key)) meant.set(key, person.id);
  const why = whyNot(listed, meant);

  const records: MeantName[] = [];
  const said: { name: string; member: string }[] = [];
  const notMentions: { name: string; why: string }[] = [];
  for (const found of mentionsIn(body, [...meant.keys(), ...why.keys()])) {
    const words = body.slice(found.at + 1, found.end);
    const member = meant.get(found.name);
    if (member === undefined) {
      if (!notMentions.some((n) => foldName(n.name) === found.name)) notMentions.push({ name: words, why: why.get(found.name) ?? "" });
      continue;
    }
    if (!records.some((r) => r.name === found.name)) records.push({ name: found.name, id: member });
    if (!said.some((s) => s.member === member)) said.push({ name: here.get(member)?.name || words, member });
  }
  return {
    records,
    mentioned: said.map((s) => s.member),
    answer: (told) => {
      const mentions = said.map((s) => s.name);
      const newMentions = said.filter((s) => told.includes(s.member)).map((s) => s.name);
      return {
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(newMentions.length > 0 ? { newMentions } : {}),
        ...(notMentions.length > 0 ? { notMentions } : {}),
      };
    },
  };
}
