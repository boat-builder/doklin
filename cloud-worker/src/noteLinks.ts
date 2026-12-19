// The links written in a note's markdown, and where each one is in its text.
//
// The worker has no editor, and agents send and receive notes as text. So
// it finds a note's links here: to show an agent each one where its document
// is now (agentLinks.ts), to write back what an agent sends, and to say who
// links to what (`links`, search.ts). They are read with the renderer's own
// parser, so a link here is what a public page draws as one. What a link
// means — its key, its record, where it leads — is src/docLinks.ts's.
//
// Only an inline link has a place a rewrite can change: `[words](address)`,
// with `<…>` around an address that needs it and a title after it. A
// reference link (`[words][ref]`), an autolink and a bare web address are
// not links to documents and are left as written.

import { Lexer, Parser, TextRenderer, type Token, type Tokens } from "marked";
import { DRIVE_FILE_ID_RE } from "./layout";
import { decodeEntities } from "./render";
import { keyTarget } from "../../src/docLinks";
import { driveDestinationOf, pageLinkOf } from "../../src/pageLink";

/** One inline link of a note. */
export type WrittenLink = {
  /** The address as markdown means it: `<…>` and escapes undone. */
  readonly href: string;
  /** The words, as a reader sees them: no formatting, no escapes. */
  readonly words: string;
  /** Where its words and its address are in the text, each `[start, end)`.
   *  Null when the link could not be placed, and is left as written. */
  readonly at: { readonly label: readonly [number, number]; readonly dest: readonly [number, number] } | null;
};

/**
 * Whether `md` may hold an inline link to a document, or to a page of a
 * workspace (`pageLinkOf`): false only when every `](` in it opens an
 * address with a scheme that is not doklin.cc's, which neither kind has
 * (`linkKey` takes no address with a scheme). Most notes link only to the
 * web, and this answers for them without reading their markdown; it errs
 * only towards true, when `linksIn` reads the note and says.
 */
export function mayLinkToDocuments(md: string): boolean {
  for (let at = md.indexOf("]("); at >= 0; at = md.indexOf("](", at + 2)) {
    let i = at + 2;
    while (md[i] === " " || md[i] === "\t" || md[i] === "\n" || md[i] === "\r") i += 1;
    if (md[i] === "<") i += 1;
    let end = i;
    while (end < md.length && end - i < 2048 && !/[\s)>]/.test(md[end])) end += 1;
    const dest = md.slice(i, end);
    if (!SCHEME.test(dest) || /doklin\.cc/i.test(dest)) return true;
  }
  return false;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// A note's links are asked for more than once in a request — the links an
// agent's write records, the links index, a move's rewriting — and again in
// the next one, whose stored text is often what the last write sent. Reading
// them is the most a change costs (Cloudflare's free plan gives a request
// 10 ms), so a text is read once while the isolate keeps it: the latest
// ones, up to a length in all. What is kept is never changed.
const READ = new Map<string, readonly WrittenLink[]>();
const READ_CHARS = 1 << 20;
let readChars = 0;

/** Every inline link of `md`, in the order the text has them. */
export function linksIn(md: string): readonly WrittenLink[] {
  const kept = READ.get(md);
  if (kept) {
    READ.delete(md);
    READ.set(md, kept);
    return kept;
  }
  const links = Object.freeze(read(md).map((link) => Object.freeze(link)));
  if (md.length * 4 > READ_CHARS) return links;
  READ.set(md, links);
  readChars += md.length;
  for (const text of READ.keys()) {
    if (readChars <= READ_CHARS) break;
    READ.delete(text);
    readChars -= text.length;
  }
  return links;
}

// The words of a link as a reader sees them, by the renderer's own parser:
// one of each for every link of every note.
const wordsParser = new Parser();
const wordsRenderer = new TextRenderer();

function read(md: string): WrittenLink[] {
  // The parser reads `\r\n` as `\n`, so places in such a text are not its own.
  const placeable = !md.includes("\r");
  const out: WrittenLink[] = [];
  // How far into the text the tokens read so far reach, and where the block
  // they are in ends: each one is found between the two, so a link's place
  // is its own and not a copy of it elsewhere.
  let cursor = 0;
  let end = md.length;
  const find = (raw: string): number => {
    const i = placeable ? md.indexOf(raw, cursor) : -1;
    if (i < 0 || i + raw.length > end) return -1;
    cursor = i + raw.length;
    return i;
  };
  const { blocks, unread } = lexed(md);
  const visit = (tokens: readonly Token[]): void => {
    for (const t of tokens) {
      // A Drive file put into a note (`![name](its Copy link)`, *Files in
      // notes*) links to it as a chip does; any other picture links nothing.
      const embed = t.type === "image" && driveDestinationOf((t as Tokens.Image).href) !== null;
      if (t.type === "link" || embed) {
        const link = t as Tokens.Link | Tokens.Image;
        const i = find(link.raw);
        const parts = inlineParts(embed ? link.raw.slice(1) : link.raw);
        if (!parts) continue;
        const words = embed ? (link as Tokens.Image).text : decodeEntities(wordsParser.parseInline((link as Tokens.Link).tokens, wordsRenderer));
        const by = embed ? i + 1 : i;
        out.push({
          href: link.href,
          words,
          at: i < 0 ? null : { label: shift(parts.label, by), dest: shift(parts.dest, by) },
        });
        continue;
      }
      const inside = childrenOf(t);
      if (inside) visit(inside);
      // A source left unread holds no link, and is not looked for: as its
      // token has it, it may not be the text's own (a list item's lines
      // lose their indent), and be found as a copy further on.
      else if (!unread.has((t as { tokens?: Token[] }).tokens ?? NONE)) find(t.raw);
    }
  };
  // The text's blocks follow one another, each as written, so each block's
  // tokens are looked for in it alone — while they do.
  let at = 0;
  let tiled = placeable;
  for (const block of blocks) {
    tiled = tiled && md.startsWith(block.raw, at);
    cursor = tiled ? Math.max(cursor, at) : cursor;
    end = tiled ? at + block.raw.length : md.length;
    visit([block]);
    at += block.raw.length;
  }
  return out;
}

const NONE: Token[] = [];

/** The text's blocks as the lexer's own `lex` makes them, except that a
 *  block's inline source is read only where it can hold a link: where it
 *  has a `[`. Reading those sources is most of the work, and most of a note
 *  is prose without one. One with a `<` is read too, since a tag changes how
 *  the sources after it read (`state.inLink`). `unread` is the tokens of
 *  each source left unread, which stay empty. */
function lexed(md: string): { blocks: Token[]; unread: ReadonlySet<Token[]> } {
  const lexer = new Lexer({ gfm: true });
  lexer.blockTokens(md.replace(/\r\n?/g, "\n"), lexer.tokens);
  const queued = lexer as unknown as { inlineQueue: { src: string; tokens: Token[] }[] };
  const unread = new Set<Token[]>();
  for (const { src, tokens } of queued.inlineQueue) {
    if (src.includes("[") || src.includes("<")) lexer.inlineTokens(src, tokens);
    else unread.add(tokens);
  }
  queued.inlineQueue = [];
  return { blocks: lexer.tokens, unread };
}

const shift = ([a, b]: [number, number], by: number): [number, number] => [a + by, b + by];

/** The tokens a token holds, in the order the text has them; null for one
 *  that holds no link. */
function childrenOf(t: Token): readonly Token[] | null {
  if (t.type === "image" || t.type === "codespan" || t.type === "code" || t.type === "html") return null;
  if (t.type === "list") return (t as Tokens.List).items.flatMap((item) => item.tokens);
  if (t.type === "table") {
    const table = t as Tokens.Table;
    return [...table.header.flatMap((c) => c.tokens), ...table.rows.flatMap((row) => row.flatMap((c) => c.tokens))];
  }
  const tokens = (t as { tokens?: Token[] }).tokens;
  return Array.isArray(tokens) && tokens.length > 0 ? tokens : null;
}

// The words of an inline link, as the parser reads them (marked's own
// `inline.link` label): a level of brackets, escapes, code spans.
const LABEL = /^\[((?:\[(?:\\[\s\S]|[^[\]\\])*\]|\\[\s\S]|`[^`]*`|[^[\]\\`])*?)\]\(/;

/** Where the words and the address are in an inline link's own source;
 *  null for any other kind of link. */
function inlineParts(raw: string): { label: [number, number]; dest: [number, number] } | null {
  const m = LABEL.exec(raw);
  if (!m) return null;
  let i = m[0].length;
  while (i < raw.length && /[ \t\n]/.test(raw[i])) i += 1;
  const start = i;
  if (raw[i] === "<") {
    for (i += 1; i < raw.length && raw[i] !== ">"; i += 1) {
      if (raw[i] === "\n") return null;
      if (raw[i] === "\\") i += 1;
    }
    if (raw[i] !== ">") return null;
    i += 1;
  } else {
    let depth = 0;
    for (; i < raw.length; i += 1) {
      const c = raw[i];
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (/\s/.test(c)) break;
      if (c === "(") depth += 1;
      else if (c === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
  }
  return { label: [1, 1 + m[1].length], dest: [start, i] };
}

/** Words as a link's label writes them: what markdown would read as
 *  formatting is escaped. */
export const labelOf = (words: string): string => words.replace(/[\\[\]*_`<~]/g, (c) => `\\${c}`);

/** `md` with each range replaced; the ranges never overlap. */
export function replaced(md: string, edits: readonly { at: readonly [number, number]; text: string }[]): string {
  let out = md;
  for (const e of [...edits].sort((a, b) => b.at[0] - a.at[0])) out = out.slice(0, e.at[0]) + e.text + out.slice(e.at[1]);
  return out;
}

/** Where a link's key leads as a document's path, workspace-relative; null
 *  when it climbs out of the workspace, or when the key is a Drive file's
 *  (`keyTarget`, src/docLinks.ts, reads a Drive *Copy link* as `{drive}`,
 *  which no path leads to). */
export function pathTarget(key: string, from: string): string | null {
  const target: unknown = keyTarget(key, from);
  return typeof target === "string" ? target : null;
}

/** A link to a Drive file: a *Copy link* whose file is a Drive file's id
 *  (`d-`), what it names, and the version it pins (`v`), null for none. */
export type DriveLink = { domain: string; workspace: string; space: string; file: string; version: number | null };

/** The Drive file `href` links to, or null for any other address. */
export function driveLinkOf(href: string): DriveLink | null {
  const page = pageLinkOf(href);
  if (!page || !DRIVE_FILE_ID_RE.test(page.file)) return null;
  const hash = href.trim().indexOf("#");
  const v = hash < 0 ? null : new URLSearchParams(href.trim().slice(hash + 1)).get("v");
  const version = v !== null && /^\d{1,9}$/.test(v.trim()) && Number(v) >= 1 ? Number(v) : null;
  return { domain: page.domain, workspace: page.workspace, space: page.space, file: page.file, version };
}
