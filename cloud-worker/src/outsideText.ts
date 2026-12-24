// Text from outside the workspace, as Markdown.
//
// A title somebody typed in a calendar, what was said in a meeting: words
// nobody here wrote and nobody here checked (integrations.ts). In a note
// they are to read as they are and do nothing. So whatever Markdown, or
// Doklin's own additions to it, would make of them is taken away:
//
//   · emphasis, code, headings, lists, quotes, tables, math and HTML, by a
//     backslash where one starts;
//   · a link or a picture whose words hide where it goes: `[words](…)` and
//     `<…>` are text. A bare address stays as it is, and is a link: it says
//     where it leads;
//   · a comment's marks (`{>>`, src/criticMarkup.ts), which are found in the
//     raw text whatever a backslash says, by one inside the mark;
//   · a mention (`@Name`, src/docPeople.ts), which a backslash does not stop
//     either, by a word joiner after the `@`: it shows nothing and breaks no
//     line;
//   · characters that reorder a line, which could make it read otherwise
//     than it is.

import { standsApart } from "../../src/docPeople";

/** Line breaks and other control characters: a space each. */
const BREAKS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
/** What turns the reading direction around, and the byte order mark. The
 *  joiners stay: emoji and several scripts are written with them. */
const UNSEEN = /[\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** `raw` as one line of words: no break, no run of spaces, nothing unseen. */
export const oneLineOf = (raw: string): string => raw.replace(BREAKS, " ").replace(UNSEEN, "").replace(/\s+/g, " ").trim();

/** An address, up to whatever Markdown could read in one. */
const ADDRESS = /https?:\/\/[A-Za-z0-9\-._/?#:&=+%,;!'()]+/gi;
/** What ends the sentence an address is in, not the address. */
const TRAILING = /[.,;:!?')]+$/;
/** What starts something: a brace takes the mark after it along, an `@`
 *  only where a name could follow, an `&` only where it writes a character. */
const STARTS = /\{[>=+\-~]?|[\\`*_[<~$]|@(?=[\p{L}\p{N}])|&(?=#?\w{1,32};)/gu;
/** What starts a block at a line's start. */
const BLOCK = /^(?:[#>+\-=|:]|(\d{1,9})(?=[.)]))/;
const JOINER = "\u2060";

/** `raw` as words inside a line of a note: they say what they say and do
 *  nothing else. */
export function plainWords(raw: string): string {
  const line = oneLineOf(raw);
  const stopped = (from: number, to: number): string =>
    line.slice(from, to).replace(STARTS, (mark: string, at: number) => {
      if (mark === "@") return standsApart(line, from + at) ? `@${JOINER}` : "@";
      return mark.replace(/./g, "\\$&");
    });
  let out = "";
  let done = 0;
  for (const found of line.matchAll(ADDRESS)) {
    const address = found[0].replace(TRAILING, "");
    out += stopped(done, found.index) + address;
    done = found.index + address.length;
  }
  return out + stopped(done, line.length);
}

/** `words`, which a line starts with, so that no block starts there. */
const atStart = (words: string): string =>
  words.replace(BLOCK, (start: string, digits: string | undefined) => (digits === undefined ? `\\${start}` : `${digits}\\`));

/** `raw` as a line of its own. */
export const plainLine = (raw: string): string => atStart(plainWords(raw));

/** How deep a list of a service's goes here. */
const MOST_DEEP = 6;

/**
 * What a service wrote as Markdown of its own — a meeting's summary, its
 * action items — as Markdown of ours: its lines, and of what they could be
 * what a summary is made of, a list, however deep, and words in bold or in
 * italics. Everything else is words (`plainLine`). With `list`, a line is one of a
 * list whether it says so or not, but for one that is bold and nothing else:
 * whose the ones below it are. A heading is bold words, or with `headings`
 * one of the third level, for a service that writes them itself.
 */
export function plainLines(raw: string, as: { list?: boolean; headings?: boolean } = {}): string {
  const blocks: string[] = [];
  let items: string[] = [];
  /** How far in each item is that the next one could be under. */
  let under: number[] = [];
  const end = (): void => {
    if (items.length > 0) blocks.push(items.join("\n"));
    items = [];
    under = [];
  };
  for (const row of raw.split(/\r\n?|\n/)) {
    const line = row.trim();
    if (line === "") continue;
    const inset = /^\s*/.exec(row)![0].replace(/\t/g, "    ").length;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const alone = /^\*\*([^*]+)\*\*:?$/.exec(line);
    if (heading || alone) {
      end();
      const words = withEmphasis((heading ?? alone)![1].replace(/\*\*/g, ""));
      if (words !== "") blocks.push(heading && as.headings ? `### ${words}` : `**${words}**`);
      continue;
    }
    const item = /^(?:[-*+\u2022]|\d{1,3}[.)])\s+(.+)$/.exec(line);
    const words = atStart(withEmphasis(item ? item[1] : line));
    if (words === "") continue;
    if (item || as.list) {
      while (under.length > 0 && under.at(-1)! >= inset) under.pop();
      items.push(`${"  ".repeat(Math.min(under.length, MOST_DEEP))}- ${words}`);
      under.push(inset);
    } else if (items.length > 0 && inset > under.at(-1)!) {
      // More of the item above, on a line of its own.
      items.push(`${items.pop()}\\\n${"  ".repeat(Math.min(under.length, MOST_DEEP + 1))}${words}`);
    } else {
      end();
      blocks.push(words);
    }
  }
  end();
  return blocks.join("\n\n");
}

/** `*italics*`. The asterisks stand where a word starts and where one ends,
 *  and so in no sum and no name. */
const ITALIC = /(?<=^|[\s(["'\u201c\u2018\u00ab\u2013\u2014-])\*(?=\S)(?<italic>[^*]+)(?<=\S)\*(?=$|[\s.,;:!?)\]"'\u201d\u2019\u00bb\u2026\u2013\u2014-])/gu;
/** `**bold**`, which may have italics in it. */
const BOLD = /\*\*(?=\S)(?<bold>(?:[^*]|\*[^\s*](?:[^*]*[^\s*])?\*)+?)(?<=\S)\*\*/gu;
const EMPHASIS = new RegExp(`${BOLD.source}|${ITALIC.source}`, "gu");

/** A line's words (`plainWords`), those in bold and in italics still so. */
function withEmphasis(line: string, kept = EMPHASIS): string {
  // `plainWords` trims, and what stood between the words stays.
  const between = (part: string): string => {
    const words = plainWords(part);
    if (words === "") return part === "" ? "" : " ";
    return `${/^\s/.test(part) ? " " : ""}${words}${/\s$/.test(part) ? " " : ""}`;
  };
  let out = "";
  let done = 0;
  for (const found of line.matchAll(kept)) {
    const { bold, italic } = found.groups!;
    const words = bold === undefined ? plainWords(italic) : withEmphasis(bold, ITALIC);
    const mark = bold === undefined ? "*" : "**";
    out += between(line.slice(done, found.index)) + (words === "" ? " " : `${mark}${words}${mark}`);
    done = found.index + found[0].length;
  }
  return (out + between(line.slice(done))).trim();
}
