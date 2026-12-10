// What the answer to an agent's markdown write says of the text it leaves
// (`notes`): a sentence for each thing the write brought in that Doklin
// draws otherwise than the agent may expect. Doklin adds a few things to
// Markdown, each written in a form other readers of Markdown ignore, and an
// agent learns each one here, at the write where it first meets it: a
// heading that is a second title, a table's colours, a callout or a drawing
// that will not draw, table comments a rewrite left out; and a link whose
// `#` or `?` cuts a document's name short, which no reader of Markdown
// opens and which an agent rarely sees for itself. Nothing is said
// otherwise, so none of it rides in an agent's context until it matters,
// and every new conversation meets it the same way, since nothing is
// remembered. A note only tells: the text is stored as it was sent.
//
// The rules are the ones a page is drawn by (render.ts: `leadTitle`, and
// the table colour, callout and drawing readers it shares with the app), so
// a note is never about something that draws as it should. Only what this
// write brought in is looked at: a line of the text that the stored note did
// not have. A write that adds no such line is not lexed at all.
//
// The help an agent is pointed to is cli/src/help.rs's (`doklin help tables`,
// `writing`, `drawings`): change both.

import { Lexer, type Token, type Tokens } from "marked";
import { leadTitle } from "./render";
import { basename, dirOf } from "./workspace";
import { hasExtension } from "./documents";
import { linksIn } from "./noteLinks";
import { CALLOUT_KINDS, parseCalloutMarker } from "../../src/calloutTypes";
import { stripComments } from "../../src/criticMarkup";
import { isDrawingLanguage, sanitizeDrawing } from "../../src/drawingSvg";
import { splitFrontmatter } from "../../src/frontmatter";
import { hrefOf, linkKey, markdownDestination } from "../../src/docLinks";
import { FROZEN, TABLE_COLOURS, colourNamed, readMark, writeMark } from "../../src/tableColour";
import { titleProblem } from "../../src/titleText";

/** At most this many sentences about comments that draw nothing; the rest are counted. */
const MAX_UNDRAWN = 3;
/** At most this many sentences about links a `#` or a `?` cuts short. */
const MAX_CUT = 3;

/**
 * The notes on a markdown write: `before` is the note as stored (null for a
 * new one), `after` what is stored now, `path` the document as the agent
 * names it.
 */
export function notesOn(before: string | null, after: string, path: string): string[] {
  const notes: string[] = [];
  const title = titleNote(before, after, path);
  if (title) notes.push(title);
  const added = addedLines(before ?? "", after);
  const drawn = SVG_FENCE.test(after);
  if (added.some((line) => mayNeedReading(line, drawn))) notes.push(...readNotes(before ?? "", after, added));
  const lost = lostNote(before ?? "", after);
  if (lost) notes.push(lost);
  if (added.some((line) => line.includes("](") && /[#?]/.test(line))) notes.push(...cutNotes(after, added));
  return notes;
}

/* ---------- A link a # or a ? cuts short ----------

   In a link's address `#` begins a heading and `?` a query, in Doklin as in
   every reader of Markdown, so a link to a document whose name holds one
   ("Brief #5") written as the name is spelled leads to the name before it,
   which is no document, and opens nothing anywhere. Every app writes those
   percent-encoded (`hrefOf`, src/docLinks.ts); the note gives the link as
   they would. */

function cutNotes(after: string, added: readonly string[]): string[] {
  const notes: string[] = [];
  for (const link of linksIn(after)) {
    if (linkKey(link.href) !== null) continue;
    const meant = uncut(link.href);
    if (meant === null) continue;
    const written = link.at ? after.slice(link.at.dest[0], link.at.dest[1]) : link.href;
    if (!added.some((line) => line.includes(written))) continue;
    const cut = link.href.trim().split(/[#?]/)[0];
    const note = `[${link.words}](${written}) opens no document: in a link's address # begins a heading and ? a query, so it leads to "${cut}". Write # as %23, ? as %3F and % as %25: [${link.words}](${markdownDestination(meant)}).`;
    if (!notes.includes(note)) notes.push(note);
  }
  if (notes.length > MAX_CUT) return [...notes.slice(0, MAX_CUT), `${notes.length - MAX_CUT} more links open no document for the same reason.`];
  return notes;
}

/** The address `href` means when its `#` and `?` are part of the name: one
 *  that names a document, or null. A `#` or `?` it starts with is a
 *  heading or a query of the note itself. */
function uncut(href: string): string | null {
  const raw = href.trim();
  if (!/[#?]/.test(raw) || /^[#?]/.test(raw)) return null;
  let whole = raw;
  try {
    whole = decodeURIComponent(raw);
  } catch {
    // a malformed escape sequence: the name as written
  }
  const meant = hrefOf(whole);
  return linkKey(meant) !== null ? meant : null;
}

/* ---------- A second title ----------

   A document's name is its title, drawn above its text (docs/architecture.md
   *The title*), so a note that opens with an H1 shows two: the same words
   twice, or two titles that nearly say the same. Either way the note asks
   for the heading to go, and for the document to be renamed to it first
   when it is the better title. */

const fold = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The H1 a note opens with, as a page reads it: after its tags, without comment markers. */
const openingTitle = (md: string): string | null => leadTitle(stripComments(splitFrontmatter(md).body));

function titleNote(before: string | null, after: string, path: string): string | null {
  const heading = openingTitle(after);
  if (heading === null) return null;
  if (before !== null && openingTitle(before) === heading) return null;
  const name = basename(path);
  if (fold(heading) === fold(name)) {
    return `It opens with "# ${heading}", its name again: the app already shows the name above the text as its title, so readers see it twice. Remove that line.`;
  }
  const to = renamedTo(path, heading);
  const rename = to ? `rename the document to it (doklin mv "${path}" "${to}")` : "rename the document to it with doklin mv";
  return `It opens with "# ${heading}", a second title under its name, "${name}", which the app shows above the text as its title. If the heading is the better title, ${rename} and remove the line; if not, remove the line.`;
}

/** Where a document renamed to `heading` would be, as a command can be
 *  typed for it; null when the heading can't be a name, or would need
 *  quoting the command can't show plainly. */
function renamedTo(path: string, heading: string): string | null {
  if (titleProblem(heading) !== null || hasExtension(heading) || /["$`\\]/.test(heading)) return null;
  const dir = dirOf(path);
  return dir ? `${dir}/${heading}` : heading;
}

/* ---------- What the write brought in ---------- */

/** The lines of `after` that `before` does not have, as many times as it has fewer of them. */
function addedLines(before: string, after: string): string[] {
  const had = new Map<string, number>();
  for (const line of before.split("\n")) had.set(line, (had.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of after.split("\n")) {
    const left = had.get(line) ?? 0;
    if (left > 0) had.set(line, left - 1);
    else added.push(line);
  }
  return added;
}

/** A table's delimiter row: `| --- | :-: |`, a pipe in it. */
const DELIMITER_ROW = /^(?=.*\|)[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
/** A comment that means to say something of a table (`<!-- row: red -->`), whether it does or not. */
const TABLE_COMMENT = /^<!--\s*(row|column|cell|table|freeze|colou?r)\s*:\s*([\s\S]*?)\s*-->$/i;
const TABLE_COMMENT_IN_LINE = /<!--\s*(row|column|cell|table|freeze|colou?r)\s*:/i;
/** A callout's marker, or what means to be one: `[!NOTE]`, `[!INFO]`. */
const CALLOUT_ATTEMPT = /\[![A-Za-z]+\]/;
const SVG_FENCE = /^[ \t>*+-]*(`{3,}|~{3,})[ \t]*svg[ \t]*$/im;

/** Whether a line the write added may be one a note is about. `drawn`:
 *  whether the text has a drawing at all. */
function mayNeedReading(line: string, drawn: boolean): boolean {
  if (DELIMITER_ROW.test(line) || TABLE_COMMENT_IN_LINE.test(line) || CALLOUT_ATTEMPT.test(line)) return true;
  return drawn && /<\/?[A-Za-z]|^[ \t>*+-]*(`{3,}|~{3,})/.test(line);
}

/** What of a lexed note a note may be about. */
type Found = {
  tables: Tokens.Table[];
  quotes: { token: Tokens.Blockquote; top: boolean }[];
  drawings: Tokens.Code[];
  /** Html written outside every table, each piece as written. */
  strays: string[];
};

function gather(tokens: readonly Token[], top: boolean, found: Found): void {
  for (const t of tokens) {
    if (t.type === "table") found.tables.push(t as Tokens.Table);
    else if (t.type === "blockquote") {
      found.quotes.push({ token: t as Tokens.Blockquote, top });
      gather((t as Tokens.Blockquote).tokens, false, found);
    } else if (t.type === "list") for (const item of (t as Tokens.List).items) gather(item.tokens, false, found);
    else if (t.type === "code") {
      if (isDrawingLanguage(String((t as Tokens.Code).lang ?? ""))) found.drawings.push(t as Tokens.Code);
    } else if (t.type === "html") found.strays.push(t.raw.trim());
    else if (t.type !== "codespan") {
      const inside = (t as { tokens?: Token[] }).tokens;
      if (Array.isArray(inside)) gather(inside, top, found);
    }
  }
}

/** Every piece of html among a cell's tokens, as written. */
function htmlIn(tokens: readonly Token[], out: string[] = []): string[] {
  for (const t of tokens) {
    if (t.type === "html") out.push(t.raw.trim());
    else if (t.type !== "codespan") {
      const inside = (t as { tokens?: Token[] }).tokens;
      if (Array.isArray(inside)) htmlIn(inside, out);
    }
  }
  return out;
}

const anyOf = (words: readonly string[], last: string): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words[words.length - 1]}`;

function readNotes(before: string, after: string, added: readonly string[]): string[] {
  const found: Found = { tables: [], quotes: [], drawings: [], strays: [] };
  gather(new Lexer({ gfm: true }).lex(after), true, found);
  const brought = (piece: string): boolean => added.some((line) => line.includes(piece));
  const notes: string[] = [];

  // Tables: each comment that means to say something and does not, and
  // whether any says something at all.
  const undrawn: string[] = [];
  let said = false;
  for (const table of found.tables) {
    [table.header, ...table.rows].forEach((row, r) => {
      for (const cell of row) {
        for (const piece of htmlIn(cell.tokens)) {
          if (!TABLE_COMMENT.test(piece)) continue;
          said = true;
          if (!readMark(piece, r === 0) && brought(piece)) undrawn.push(whyUndrawn(piece, r === 0));
        }
      }
    });
  }
  for (const piece of found.strays) if (TABLE_COMMENT.test(piece) && brought(piece)) undrawn.push(whyUndrawn(piece, null));
  const reasons = [...new Set(undrawn)];
  notes.push(...reasons.slice(0, MAX_UNDRAWN));
  if (reasons.length > MAX_UNDRAWN) notes.push(`${reasons.length - MAX_UNDRAWN} more table comments draw nothing either: doklin help tables.`);

  // What a table can say, for a note's first: unless it already says something, or means to.
  if (found.tables.length > 0 && !said && !heldTable(before)) {
    notes.push(
      `A table here can take colours, stripes and a frozen header row or first column, written as comments in its cells that other readers of Markdown don't show, such as <!-- row: red -->: doklin help tables.`,
    );
  }

  // Callouts: a quote that means to be one and is not.
  const kinds = anyOf(CALLOUT_KINDS.map((k) => `[!${k.toUpperCase()}]`), "or");
  for (const { token, top } of found.quotes) {
    const nl = token.text.indexOf("\n");
    const first = (nl === -1 ? token.text : token.text.slice(0, nl)).trim();
    const marker = /^\[!([A-Za-z]+)\]/.exec(first);
    if (!marker || !brought(marker[0])) continue;
    const callout = parseCalloutMarker(first);
    if (callout && top) continue;
    if (callout) notes.push(`"> ${first}" in a list or another quote stays a plain quote: a callout is never inside anything.`);
    else if (!(CALLOUT_KINDS as readonly string[]).includes(marker[1].toLowerCase())) notes.push(`"> ${first}" stays a plain quote: a callout is ${kinds}.`);
    else notes.push(`"> ${first}" stays a plain quote: a callout's marker is alone on its line, and its text goes on the "> " lines under it.`);
  }

  // Drawings: one the write changed that is not a drawing a page can draw.
  for (const drawing of found.drawings) {
    if (!added.some((line) => line.trim() !== "" && drawing.raw.includes(line))) continue;
    const drawn = sanitizeDrawing(drawing.text, "note-");
    if (drawn.ok) continue;
    const why = drawn.message.charAt(0).toLowerCase() + drawn.message.slice(1);
    notes.push(`A \`\`\`svg drawing shows as its source, not as a picture, until it is fixed: ${why.replace(/\.$/, "")}. doklin help drawings says what one holds.`);
  }
  return notes;
}

/** Why a comment that means to say something of a table draws nothing.
 *  `header`: whether it is in the header row; null outside every table. */
function whyUndrawn(piece: string, header: boolean | null): string {
  const said = TABLE_COMMENT.exec(piece);
  const kind = (said?.[1] ?? "").toLowerCase();
  const value = (said?.[2] ?? "").toLowerCase();
  const shown = `"${piece}" draws nothing`;
  if (header === null) return `${shown}: only a comment in a table's cell does.`;
  if (kind === "colour" || kind === "color") {
    const colour = colourNamed(value) ?? "red";
    return `${shown}: say what it colours, as <!-- row: ${colour} -->, <!-- column: ${colour} --> or <!-- cell: ${colour} -->.`;
  }
  if (kind === "table") {
    if (value === "striped") return `${shown}: a table's stripes are said in a cell of its header row.`;
    return `${shown}: a table itself can only be striped, <!-- table: striped -->; its rows, columns and cells take colours.`;
  }
  if (kind === "freeze") {
    if ((FROZEN as readonly string[]).includes(value)) return `${shown}: what a table keeps in view is said in a cell of its header row.`;
    return `${shown}: freeze takes ${anyOf([...FROZEN], "or")}.`;
  }
  if (kind === "column" && colourNamed(value)) return `${shown}: a column's colour is said in its header cell.`;
  return `${shown}: "${value}" is not one of the colours, which are ${anyOf([...TABLE_COLOURS], "and")}.`;
}

/** Whether a note holds a table; read only when it may. */
function heldTable(md: string): boolean {
  if (!md.split("\n").some((line) => DELIMITER_ROW.test(line))) return false;
  const found: Found = { tables: [], quotes: [], drawings: [], strays: [] };
  gather(new Lexer({ gfm: true }).lex(md), true, found);
  return found.tables.length > 0;
}

/* ---------- Table comments a write left out ----------

   A table's colours, stripes and what it keeps in view are nothing but
   comments in its cells (src/tableColour.ts), so a table written again from
   its words alone loses them. A comment moved, or changed to another
   colour, is no loss; one fewer of a kind is. */

const MARK_IN_TEXT = /<!--\s*(?:row|column|cell|table|freeze)\s*:\s*[a-z]+\s*-->/gi;

/** How many of each marker a text holds, written as Doklin writes it. */
function marksIn(md: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (!md.includes("<!--")) return counts;
  for (const [piece] of md.matchAll(MARK_IN_TEXT)) {
    const mark = readMark(piece, true);
    if (!mark) continue;
    const written = writeMark(mark);
    counts.set(written, (counts.get(written) ?? 0) + 1);
  }
  return counts;
}

const kindOf = (written: string): string => written.replace(/^<!--\s*(\w+).*$/, "$1");

function lostNote(before: string, after: string): string | null {
  const had = marksIn(before);
  if (had.size === 0) return null;
  const has = marksIn(after);
  const count = (marks: Map<string, number>, kind: string) =>
    [...marks].filter(([written]) => kindOf(written) === kind).reduce((n, [, k]) => n + k, 0);
  const lost: string[] = [];
  for (const [written, n] of had) {
    if (count(has, kindOf(written)) >= count(had, kindOf(written))) continue;
    const gone = n - (has.get(written) ?? 0);
    if (gone > 0) lost.push(gone > 1 ? `${written} (${gone})` : written);
  }
  if (lost.length === 0) return null;
  return `This write leaves out table comments the note had: ${anyOf(lost, "and")}. What they coloured, striped or kept in view is gone with them; if that was not meant, put them back in their cells.`;
}
