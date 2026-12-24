// What the `@` list offers, wherever an `@` is typed: in a note's text
// (src/mentionMenu.ts) and in a comment's box (src/CommentsRail.tsx). One
// answer for both, drawn by one list (src/atListView.ts), so an `@` is the
// same thing everywhere.
//
// An `@` opens the list where it stands apart: at the start, or after a
// space or punctuation; never inside a word (an email address stays one).
// What is typed after it filters the list's groups: **Date** (`datesFor`,
// src/docDates.ts), **People** (`peopleFor`, src/docPeople.ts: those who
// can open the document, a line, then everyone else), in a comment on a
// note **Your agents** (`taggable`, src/docAgents.ts), and, where a link
// has a place (a document in a workspace), **Documents** (`documentsFor`,
// src/docLinks.ts). A space when nothing matches ends the list and leaves
// the text as typed, unless a date is being typed, which has a space in it.
//
// What a pick writes is its place's own: a note takes a pill or a link, a
// comment's box plain words (`@Name`, `wordsLink` of src/docLinks.ts).
//
// Pure, so it is tested without an editor (verify-harness/people.test.mjs).
// The iPhone's comment fields ask a port of it
// (ios/DoklinKit/Sources/DoklinKit/Markdown/AtList.swift): change both;
// verify-harness/at-fixture.json holds them to it. The iPhone's note is
// this code itself, in the editor's page.

import { dateBegun, datesFor, type DateOffer, type Day } from "./docDates";
import { documentsFor, type DocumentIndex, type WorkspaceDocument } from "./docLinks";
import { peopleFor, standsApart, type Person } from "./docPeople";

/** One thing the list offers. */
export type AtRow =
  | { kind: "date"; offer: DateOffer }
  | { kind: "person"; person: Person; opens: boolean }
  | { kind: "agent"; agent: Person }
  | { kind: "doc"; doc: WorkspaceDocument };

/** What the list has to offer from, where it opened. */
export type AtSource = {
  /** The people who can be mentioned; null where nobody can be (a
   *  document in no workspace, a directory not heard yet). */
  people: Person[] | null;
  /** Who can open the document, by member id; null when everyone can. */
  readers: ReadonlySet<string> | null;
  /** The person's own agents a tag here calls. Absent where a tag calls
   *  nobody: a note's text, a file's comments. */
  agents?: Person[];
  /** The documents a link can go to, where a link has a place: `index`
   *  null while they are being found, `from` the document the link is
   *  written in or on, `recent` what changed lately, latest first. Absent
   *  where a link has no place: a document in no workspace. */
  docs?: { index: DocumentIndex | null; from: string | null; recent: string[] };
};

/** What each group of rows is called. */
export const AT_GROUP: Record<AtRow["kind"], string> = { date: "Date", person: "People", agent: "Your agents", doc: "Documents" };

/** How many people, how many agents and how many documents the list shows. */
const PEOPLE_ROWS = 5;
const AGENT_ROWS = 5;
const DOC_ROWS = 6;
/** Past this many characters after the `@`, it was not a pick. */
const LONGEST = 60;

/** What the list says while the start of a typed date offers nothing yet. */
const DATE_HINT = "A date is a day and a month: “5 dec”, “dec 5” or “5/12”.";

/** Whether an `@` typed at `at` of `text` opens the list. */
export const atOpens = (text: string, at: number): boolean => standsApart(text, at);

/** Whether `query`, what is between the `@` and the caret, can still be
 *  the start of a pick: not too long, on one line, no space straight after
 *  the `@`. */
export const atHolds = (query: string): boolean => query.length <= LONGEST && !query.includes("\n") && !query.startsWith(" ");

/** What the list offers for `query` on the day `today`: dates, then
 *  people, then the person's own agents, then documents. */
export function atRows(query: string, source: AtSource, today: Day): AtRow[] {
  const rows: AtRow[] = datesFor(query, today).map((offer) => ({ kind: "date", offer }));
  if (source.people) {
    for (const found of peopleFor(query, source.people, source.readers).slice(0, PEOPLE_ROWS)) rows.push({ kind: "person", ...found });
  }
  for (const { person } of peopleFor(query, source.agents ?? [], null).slice(0, AGENT_ROWS)) rows.push({ kind: "agent", agent: person });
  if (source.docs?.index) {
    for (const doc of documentsFor(query, source.docs.from, source.docs.index, source.docs.recent).slice(0, DOC_ROWS)) rows.push({ kind: "doc", doc });
  }
  return rows;
}

/** Whether the list has ended: `rows`, what it offers for `query`, is
 *  nothing, after a space. It was text after all. A date being typed keeps
 *  it open through its space. */
export const atEnded = (query: string, rows: AtRow[]): boolean => rows.length === 0 && query.endsWith(" ") && !dateBegun(query);

/** What the list says when it offers nothing for `query`; null when it
 *  has nothing to say, and does not show. */
export function atNone(query: string, source: AtSource): string | null {
  if (dateBegun(query)) return DATE_HINT;
  if (source.docs && !source.docs.index) return "Finding documents…";
  if (source.docs) return source.people ? "No person or document is called that." : "No document is called that.";
  return source.people ? "No person is called that." : null;
}
