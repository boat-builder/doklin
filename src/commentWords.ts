// What a comment says, as it is shown. A comment's body is plain words in
// which two things are read: a mention, `@Maya Chen` (src/docPeople.ts), and
// a link to a document, `[launch-plan](../GTM/launch-plan.md)`
// (`linksInWords`, src/docLinks.ts). Each mention shows as a pill with its
// person's name now, and so does an agent the reader tagged
// (src/docAgents.ts); each link as its words, a named one's its document's
// name now, opening the file its record means wherever that is now. Nothing
// else in a comment is markdown, and a link that is not to a document (the
// web, a file of another kind: `linkKey` null) stays the words it is.
//
// Pure, so it is tested without an editor (verify-harness/doclinks.test.mjs).
// The iPhone ports it for its comments
// (ios/DoklinKit/Sources/DoklinKit/Comments/Words.swift): change both;
// verify-harness/words-fixture.json holds them to it.

import { linksInWords, relativePath, resolveLink, shownWords, type DocumentIndex, type WorkspaceDocument } from "./docLinks";
import { mentionParts, type Person, type TextPart } from "./docPeople";
import type { LinkRecord, PersonRecord } from "./metaFile";

/** The people a comment's mentions are drawn by: its document's person
 *  records, and the workspace's people; and, for a comment of the reader's
 *  own, the agents a tag in it calls. */
export type WordsPeople = { records: PersonRecord[]; list: Person[]; agents?: Person[] };

/** The documents a comment's links are drawn by: the document the comment
 *  is on (workspace-relative, what a link's destination starts from), its
 *  link records, and the workspace's documents (null until they are known). */
export type WordsLinks = { from: string; records: LinkRecord[]; docs: DocumentIndex | null };

/** A link to a document as a comment shows it: `link` its destination as
 *  written, `words` what it shows, `doc` the document it opens (null: none
 *  here), `closed` a link whose file this person can't open here, greyed. */
export type LinkPart = { link: string; words: string; doc: WorkspaceDocument | null; closed: boolean };

/** A comment's words in the order they are said: text, people, links. */
export type WordsPart = TextPart | LinkPart;

export function wordsParts(text: string, people: WordsPeople | null, links: WordsLinks | null): WordsPart[] {
  const parts: WordsPart[] = [];
  const said = (words: string) => {
    if (words === "") return;
    if (people) parts.push(...mentionParts(words, people.records, people.list, people.agents));
    else parts.push({ text: words });
  };
  let from = 0;
  for (const found of links ? linksInWords(text) : []) {
    const part = linkPart(found.href, found.words, links!);
    if (!part) continue;
    said(text.slice(from, found.at));
    parts.push(part);
    from = found.end;
  }
  said(text.slice(from));
  return parts;
}

/** The link `[words](href)` as a comment shows it; null for one that is not
 *  to a document, which stays text. Until the workspace's documents are
 *  known it shows as written, and opens nothing. */
function linkPart(href: string, words: string, links: WordsLinks): LinkPart | null {
  if (!links.docs) return resolveLink(href, links.from, links.records, EMPTY) ? { link: href, words, doc: null, closed: false } : null;
  const resolved = resolveLink(href, links.from, links.records, links.docs);
  if (!resolved) return null;
  return { link: href, words: shownWords(words, resolved), doc: resolved.doc, closed: resolved.by === "record" && resolved.doc === null };
}

const EMPTY: DocumentIndex = { list: [], byId: new Map(), byPath: new Map() };

/** The address a click on `link` follows, from the document at `from`: to
 *  where its document is now, each name in the path escaped so that it is
 *  read back as it is (`linkTargetPath`); a link with no document here
 *  goes as it is written. */
export const linkToFollow = (from: string, link: LinkPart): string =>
  link.doc ? relativePath(from, link.doc.path).split("/").map(encodeURIComponent).join("/") : link.link;
