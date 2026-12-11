// What a move does to one note's links.
//
// A rename or a move leaves every link with a record working: its file is
// found by its id. What goes stale is the text: the path a link is written
// with, and a named link's words. So whoever moves something rewrites the
// notes around it: a device for the notes it holds (`after_move`,
// engine/src/links/moved.rs), the worker for a browser's move and an
// agent's (linkRewrite.ts). Both go by this one rule, held together by
// verify-harness/links-fixture.json (`moved`): change both.
//
// The rule is two saves, so nothing here decides what a link may say:
//
//   1. the note as it was, saved where everything was: a link with no
//      record gets one, by its path as it led then (rule 3 of `linksToSave`,
//      src/docLinks.ts);
//   2. that, saved where everything is now: each link with a record is
//      written from where its document is (rule 2), unless that would say
//      where a document went to people who cannot open it (rule 4).
//
// The note itself may be what moved: then the path its links are written
// from is what changed.
//
// A comment on the note links a document too (`linksInWords`,
// src/docLinks.ts), and its words are never written again: what keeps its
// link working is its record, under the destination it says. So each of the
// two saves files the sidecar's records as a save does (`linksForSidecar`):
// the ones the text uses, and one for each link in a comment, the one there
// is or, where there is none, by its path as it led at that save.
//
// A document with no file id (in a folder that does not sync, a file no
// file list carries yet, a note's html version, which has none of its own to
// the apps: `documentsOf`) is given a stand-in by whoever walks the notes
// (`standIn`), so that a link by its path follows it through the move. A
// stand-in is the walk's own: no record is written with one.

import { linkKey, linksForSidecar, linksToSave, markdownDestination, type DocumentIndex, type NoteLink } from "../../src/docLinks";
import type { LinkRecord } from "../../src/metaFile";
import { labelOf, linksIn, replaced, type WrittenLink } from "./noteLinks";

/** Where a note is: its path as its links are written from, and its section
 *  (null: Library). */
export type NotePlace = { path: string; section: string | null };

/** The id a walk gives the document at `path` (where it was before the move)
 *  when it has none. */
export const standIn = (path: string): string => `\u0000${path.toLowerCase()}`;
export const isStandIn = (file: string): boolean => file.startsWith("\u0000");

/**
 * A note's text and the records its sidecar is to hold, once something
 * moved: the note (`note.before` is not `note.after`), documents it links
 * to (`docs.before` is not `docs.after`), or both. `stored.said` is the
 * words of each comment on it. Null when the move changes neither.
 *
 * A link the text cannot be changed at (`WrittenLink.at` null) stays as
 * written, and its record stays under the destination it is written with.
 */
export function afterMove(
  note: { before: NotePlace; after: NotePlace },
  stored: { text: string; records: readonly LinkRecord[]; said: readonly string[] },
  docs: { before: DocumentIndex; after: DocumentIndex },
  links: readonly WrittenLink[] = linksIn(stored.text),
): { text: string; records: LinkRecord[] } | null {
  const keys = links.map((l) => linkKey(l.href));
  const written: NoteLink[] = links.map((l) => ({ href: l.href, words: l.words }));
  const then = linksToSave(note.before, written, [...stored.records], docs.before);
  const now = linksToSave(note.after, then.links, then.records, docs.after);

  const fileOf = new Map(now.records.map((r) => [r.id, r.file]));
  const edits: { at: readonly [number, number]; text: string }[] = [];
  const used: LinkRecord[] = [];
  links.forEach((l, i) => {
    const out = now.links[i];
    const file = fileOf.get(linkKey(out.href) ?? "");
    if (l.at) {
      if (out.href !== l.href) edits.push({ at: l.at.dest, text: markdownDestination(out.href) });
      if (out.words !== l.words) edits.push({ at: l.at.label, text: labelOf(out.words) });
    }
    const key = l.at ? linkKey(out.href) : keys[i];
    if (file !== undefined && !isStandIn(file) && key !== null && !used.some((r) => r.id === key)) used.push({ id: key, file });
  });
  // The comments' links, by the same two saves.
  const said = [...stored.said];
  const first = linksForSidecar(then.records, said, [...stored.records], note.before, docs.before);
  const records = linksForSidecar(used, said, first, note.after, docs.after).filter((r) => !isStandIn(r.file));

  // A record the note no longer uses goes with the next write, as in any
  // save; alone it is no reason for one.
  const text = replaced(stored.text, edits);
  const filed = new Map(stored.records.map((r) => [r.id, r.file]));
  const held = records.every((r) => filed.get(r.id) === r.file);
  return text === stored.text && held ? null : { text, records };
}
