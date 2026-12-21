// The renderer: marked with
// the app's own reading CSS, light and dark, column widths from the meta
// sidecar as a <colgroup>, links between public notes rewritten, the MD/HTML
// pill, and the tags that name the page's modules. Pure string work: what feeds it
// (pages.ts) does the reading.
//
// Everything renders without JavaScript, and no page carries a script of its
// own: the policy a page is served under (public.ts) runs the page's two
// modules and nothing written into a page. A ```svg drawing is drawn here,
// through the app's own sanitizer (src/drawingSvg.ts); a ```mermaid flowchart
// keeps its source as a code block until the flowchart module swaps the
// picture in, and stays a code block for a reader with scripts off. Any
// other kind of Mermaid diagram is a code block and nothing else. A table is
// drawn here whole; the tables module only keeps its header row in view
// while its rows are read. A callout (`> [!NOTE]`, GitHub's alert) is drawn
// as the app draws it, from the app's own kinds (src/calloutTypes.ts).

import { Marked, Renderer, TextRenderer, type Token, type Tokens } from "marked";
import { escapeHtml } from "./http";
import { deriveId, type TableCols } from "../../src/metaFile";
import {
  COLOUR_ATTR,
  STRIPED_ATTR,
  TABLE_COLOURS,
  colourAt,
  readMark,
  striped,
  tableColours,
  type ColourMark,
  type TableColour,
} from "../../src/tableColour";
import { isDrawingLanguage, sanitizeDrawing } from "../../src/drawingSvg";
import { CALLOUTS, calloutIconSvg, parseCalloutMarker, type CalloutKind } from "../../src/calloutTypes";
import { isFlowchart, isMermaidLanguage } from "../../src/flowchart/kind";
import { FONT_PRELOAD, KIND_COLOURS, PAGE_THEME } from "./theme";
import type { PageDriveLink } from "./pageFiles";

/* ---------- Words ---------- */

/** First ~200 visible characters of a document, markdown syntax removed — the description meta. */
export function deriveDescription(md: string): string {
  const text = md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^[ \t]*>[ \t]*\[![A-Za-z]+\][ \t]*$/gm, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    // The row under a table's header (`| :-- | :-: | --: |`): its colons
    // are no words either.
    .replace(/^[ \t|:-]*-[ \t|:-]*$/gm, " ")
    .replace(/[*_~>#|-]/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/** A document that opens with an H1 names itself. Null: no lead heading. */
export function leadTitle(md: string): string | null {
  const lines = md.split("\n");
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i += 1;
  const m = lines[i]?.match(/^#[ \t]+(.+?)[ \t]*#*[ \t]*$/);
  if (!m) return null;
  const text = m[1]
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .trim();
  return text ? text.slice(0, 256) : null;
}

/* ---------- Table column widths ----------

   The desktop keeps a table's column widths in <stem>.meta.jsonl as `tcols`
   records (src/tableWidths.ts, metaFile.ts). They can't live in markdown,
   so the public page re-attaches them at render time — which means the
   identity function has a second implementation here. A table is identified
   by its column count plus its header row's PLAIN text, chosen so both sides
   can compute it: ProseMirror reads `cell.textContent`, and marked's
   TextRenderer flattens the header cell's inline tokens to the same string
   (`| **Q3** |` and `| Q3 |` are one header on both sides). A tag or a
   comment written in a header cell is none of its text on either side
   (`HeaderText`); a colour's comment is out of the cell before that
   (`tinted`). The id itself comes from the app's own `deriveId`, imported.
   test/run.mjs checks the signature against src/tableWidths.ts, so a
   change there fails a test instead of quietly dropping widths from
   published pages. */

const normalizeHeaderText = (s: string): string => s.replace(/\s+/g, " ").trim();

/** A header cell's text as the app's editor reads it: the words, and
 *  nothing for html written among them. */
class HeaderText extends TextRenderer {
  override html(): string {
    return "";
  }
}
const HEADER_TEXT = new HeaderText();

/* ---------- Table colours ----------

   A table's colours and its stripes are comments in its cells
   (src/tableColour.ts, whose reading this is: the editor, the iPhone's
   reader and a page agree on them). The comments are taken out of the
   cells, and each cell is drawn with what they come to for it: its colour,
   or a stripe. */

/** A cell as the table's renderer draws it. */
type TintedCell = Tokens.TableCell & { colour?: TableColour | null; striped?: boolean };

/** The colour comments among a cell's tokens, taken out of them. */
function takeMarks(tokens: Token[], header: boolean, said: ColourMark[] = []): ColourMark[] {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const mark = token.type === "html" ? readMark(token.raw, header) : null;
    if (mark) {
      said.push(mark);
      tokens.splice(i--, 1);
    } else if ("tokens" in token && token.tokens) takeMarks(token.tokens, header, said);
  }
  return said;
}

/** A table's cells, each told what it is drawn in. */
function tinted(table: Tokens.Table): void {
  const rows = [table.header, ...table.rows];
  const colours = tableColours(rows.map((row, r) => row.map((cell) => takeMarks(cell.tokens, r === 0))));
  rows.forEach((row, r) =>
    row.forEach((cell: TintedCell, c) => {
      cell.colour = colourAt(colours, r, c);
      cell.striped = striped(colours, r);
    }),
  );
}

/** Mirror of src/tableWidths.ts `tableSignature` — byte-compatible; the worker test asserts it. */
export function tableSignature(colCount: number, headerTexts: string[]): string {
  return [String(colCount), ...headerTexts.map(normalizeHeaderText)].join("\n");
}

// remark (the app's parser) resolves character references while building the
// document, so ProseMirror's textContent for `R&amp;D` is "R&D". marked
// leaves them alone and escapes on output instead — decode here so a header
// written with an entity still matches its record.
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/* ---------- Links between notes ---------- */

/** What becomes of a link: kept as written, rewritten to a public URL, or
 *  dropped to its words. `words`, when given, are the ones it shows instead
 *  of its own: a named link's are its document's name now (src/docLinks.ts). */
export type LinkOutcome = { kind: "keep" } | { kind: "rewrite"; href: string; words?: string } | { kind: "text" };
/** What becomes of the link to `href` whose words read `words`. */
export type LinkResolver = (href: string, words: string) => LinkOutcome;

/* ---------- The markdown ---------- */

export type MarkdownInputs = {
  /** Stored column widths for this note's tables. */
  tcols: TableCols[];
  links: LinkResolver;
  /** Called once with every link and picture's address before any is
   *  drawn: what `links` answers from is looked up here. */
  prepare?: (hrefs: readonly string[]) => Promise<void>;
  /** A Drive file of this workspace the address names, as the page draws
   *  it (pageFiles.ts); asked before `links`. */
  drive?: (href: string) => PageDriveLink | null;
};

/* ---------- Drive files ----------

   A Drive link in a sentence is a chip; the same link as a picture alone in
   its paragraph is an embed, at the top level, in a quote or in a callout,
   and a chip in a list item or a table's cell (src/driveEmbed.ts: change
   both). Paragraphs that may hold an embed are marked before rendering: a
   renderer can't tell where a paragraph is. */

type EmbeddableParagraph = Tokens.Paragraph & { embed?: Tokens.Image };

function markEmbeds(tokens: Token[]): void {
  for (const token of tokens) {
    if (token.type === "blockquote") {
      markEmbeds((token as Tokens.Blockquote).tokens);
      const callout = (token as CalloutToken).callout;
      if (callout) markEmbeds(callout.body);
    }
    if (token.type !== "paragraph") continue;
    const parts = (token as Tokens.Paragraph).tokens.filter((t) => !(t.type === "text" && t.raw.trim() === ""));
    if (parts.length === 1 && parts[0].type === "image") (token as EmbeddableParagraph).embed = parts[0] as Tokens.Image;
  }
}

/* ---------- Callouts ----------

   A top-level quote whose first line is a marker (`[!NOTE]` alone, any
   case) is a callout, as in the app (src/callout.ts): only top level, as
   GitHub requires. Found before rendering — a renderer can't tell a quote's
   depth — and its body lexed again without the marker line. */

type CalloutToken = Tokens.Blockquote & { callout?: { kind: CalloutKind; body: Token[] } };

function markCallouts(tokens: Token[], lex: (md: string) => Token[]): void {
  for (const token of tokens) {
    if (token.type !== "blockquote") continue;
    const text = (token as Tokens.Blockquote).text;
    const nl = text.indexOf("\n");
    const found = parseCalloutMarker(nl === -1 ? text : text.slice(0, nl));
    if (!found) continue;
    (token as CalloutToken).callout = { kind: found.kind, body: nl === -1 ? [] : lex(text.slice(nl + 1)) };
  }
}

/** The app's callout markup (App.css restated in PAGE_CSS): the title, then the body. */
function calloutHtml(kind: CalloutKind, body: string): string {
  return `<div class="callout callout-${kind}" role="note"><p class="callout-title">${calloutIconSvg(kind)}${CALLOUTS[kind].name}</p><div class="callout-body">${body}</div></div>\n`;
}

/**
 * A note's body as HTML. The overrides are a plain object, not a Renderer
 * subclass: marked merges overrides with `for (const prop in renderer)`, and
 * a class's methods are non-enumerable — a subclass silently never runs.
 * The stock output comes from our own base Renderer, borrowing the live
 * parser.
 */
export async function markdownHtml(md: string, inputs: MarkdownInputs): Promise<string> {
  const byId = new Map(inputs.tcols.map((r) => [r.id, r.cols]));
  const seenSignatures = new Map<string, number>();
  let drawings = 0;
  const base = new Renderer();
  const borrow = (self: Renderer) => {
    base.parser = self.parser;
    base.options = self.options;
  };
  // A cell says what it is drawn in (`tinted`): its colour, else its stripe.
  const cell = base.tablecell.bind(base);
  base.tablecell = (token: TintedCell): string => {
    const says = token.colour ? ` ${COLOUR_ATTR}="${token.colour}"` : token.striped ? ` ${STRIPED_ATTR}` : "";
    return says ? cell(token).replace(/^<t[hd]/, (tag) => tag + says) : cell(token);
  };
  const instance = new Marked({
    gfm: true,
    breaks: false,
    async: false,
    renderer: {
      table(this: Renderer, token: Tokens.Table): string {
        borrow(this);
        // In a block of its own (TABLE_BLOCK), inside the box that scrolls it
        // sideways; the page's tables module stands the copy of its header
        // row in the block, outside that box.
        const block = (table: string) =>
          `<div class="${TABLE_BLOCK}"><div class="${TABLE_SCROLL}">${table}</div></div>\n`;
        tinted(token);
        const html = base.table(token);
        if (byId.size === 0) return block(html);
        // HeaderText flattens the cell's inline tokens to plain text — the
        // same string ProseMirror's cell.textContent yields on the desktop.
        const headerTexts = token.header.map((cell) => decodeEntities(this.parser.parseInline(cell.tokens, HEADER_TEXT)));
        const signature = tableSignature(token.header.length, headerTexts);
        const nth = seenSignatures.get(signature) ?? 0;
        seenSignatures.set(signature, nth + 1);
        const cols = byId.get(deriveId(signature, nth));
        if (!cols || !cols.some((w) => w > 0)) return block(html);
        const group = cols
          .slice(0, token.header.length)
          .map((w) => (w > 0 ? `<col style="width:${w}px">` : "<col>"))
          .join("");
        return block(html.replace("<table>", `<table class="dk-cols"><colgroup>${group}</colgroup>`));
      },
      code(this: Renderer, token: Tokens.Code): string {
        borrow(this);
        // A drawing: the app's sanitizer, with a namespace per drawing so two
        // on one page never share a marker. One that doesn't parse stays its
        // source, as the app shows it.
        const lang = String(token.lang ?? "");
        // A flowchart: its code block, marked so the page asks for the module that draws it.
        if (isMermaidLanguage(lang) && isFlowchart(token.text)) {
          return base.code({ ...token, lang: "mermaid" }).replace("<pre>", `<pre ${FLOWCHART_MARK}>`);
        }
        if (!isDrawingLanguage(lang)) return base.code(token);
        const drawn = sanitizeDrawing(token.text, `dg${++drawings}-`);
        if (!drawn.ok) return base.code(token);
        return `<figure class="dk-drawing">${drawn.svg}</figure>\n`;
      },
      link(this: Renderer, token: Tokens.Link): string {
        borrow(this);
        const words = decodeEntities(this.parser.parseInline(token.tokens, this.parser.textRenderer));
        const drive = inputs.drive?.(token.href) ?? null;
        if (drive === "words") return this.parser.parseInline(token.tokens);
        if (drive) return drive.chip(words);
        const outcome = inputs.links(token.href, words);
        if (outcome.kind === "keep") return base.link(token);
        if (outcome.kind === "text") return this.parser.parseInline(token.tokens);
        if (outcome.words === undefined || outcome.words === words) return base.link({ ...token, href: outcome.href });
        const said: Tokens.Text = { type: "text", raw: outcome.words, text: outcome.words, escaped: false };
        return base.link({ ...token, href: outcome.href, tokens: [said] });
      },
      blockquote(this: Renderer, token: Tokens.Blockquote): string {
        borrow(this);
        const callout = (token as CalloutToken).callout;
        if (!callout) return base.blockquote(token);
        return calloutHtml(callout.kind, this.parser.parse(callout.body));
      },
      paragraph(this: Renderer, token: Tokens.Paragraph): string {
        borrow(this);
        const lone = (token as EmbeddableParagraph).embed;
        const drive = lone ? (inputs.drive?.(lone.href) ?? null) : null;
        if (lone && drive && drive !== "words") return drive.embed(lone.text, lone.title ?? "");
        return base.paragraph(token);
      },
      image(this: Renderer, token: Tokens.Image): string {
        borrow(this);
        const drive = inputs.drive?.(token.href) ?? null;
        if (drive === "words") return escapeHtml(token.text);
        if (drive) return drive.chip(token.text);
        // A picture on the web is shown. One in the workspace is its alt
        // text: pictures stay on the device that has them (`syncs`,
        // layout.ts), so there is none to serve.
        if (inputs.links(token.href, token.text).kind === "keep") return base.image(token);
        return escapeHtml(token.text);
      },
    },
  });
  const tokens = instance.lexer(md);
  markCallouts(tokens, (body) => instance.lexer(body));
  markEmbeds(tokens);
  if (inputs.prepare) {
    // Every link and picture the note has, so their documents are looked
    // up in one go before any is drawn.
    const hrefs: string[] = [];
    void instance.walkTokens(tokens, (t) => {
      if (t.type === "link" || t.type === "image") hrefs.push((t as Tokens.Link).href);
    });
    await inputs.prepare(hrefs);
  }
  return instance.parser(tokens);
}

/* ---------- Page chrome ---------- */

export type PageMeta = {
  title: string;
  description: string;
  hostname: string;
  /** Absolute URL of the page — og:url and the pill's links. */
  pageUrl: string;
  ogType: "article" | "website";
};

const FAVICON_LINKS = `<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">`;

function headHtml(m: PageMeta): string {
  const origin = new URL(m.pageUrl).origin;
  return `<meta charset="utf-8">
${FAVICON_LINKS}
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(m.title)}</title>
<meta name="description" content="${escapeHtml(m.description)}">
<meta property="og:type" content="${m.ogType}">
<meta property="og:site_name" content="${escapeHtml(m.hostname)}">
<meta property="og:title" content="${escapeHtml(m.title)}">
<meta property="og:description" content="${escapeHtml(m.description)}">
<meta property="og:url" content="${escapeHtml(m.pageUrl)}">
<meta property="og:image" content="${origin}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${origin}/og.png">`;
}

/**
 * The MD/HTML pill, when a note has both versions: the html rendition is the
 * default (the polished, human-facing document) at the page's own URL, the
 * markdown at ?v=md.
 */
function pillHtml(pageUrl: string, active: "md" | "html"): string {
  const md = `${pageUrl}${pageUrl.includes("?") ? "&" : "?"}v=md`;
  return `<div class="page-top"><nav class="view-pill" aria-label="Document version">
<a class="view-seg ${active === "md" ? "is-active" : ""}" href="${escapeHtml(md)}">MD</a>
<a class="view-seg ${active === "html" ? "is-active" : ""}" href="${escapeHtml(pageUrl)}">HTML</a>
</nav></div>`;
}

const footerHtml = (hostname: string): string =>
  `<footer>published via <a href="/">${escapeHtml(hostname)}</a></footer>`;

export type NotePageInputs = {
  meta: PageMeta;
  /** Whether the note has an html rendition — the pill shows when it does. */
  hasHtml: boolean;
  /** The title drawn above the body, or null when the body opens with its own H1. */
  heading: string | null;
  bodyHtml: string;
  /** The tag the page's modules are served under (/__web/<tag>/flowchart.js, tables.js). */
  webTag: string;
};

export function notePageHtml(p: NotePageInputs): string {
  return `<!doctype html>
<html lang="en">
<head>
${headHtml(p.meta)}
${FONT_PRELOAD}
<style>${PAGE_CSS}</style>
</head>
<body>
${p.hasHtml ? pillHtml(p.meta.pageUrl, "md") : ""}
<main class="doc">
${p.heading === null ? "" : `<h1>${escapeHtml(p.heading)}</h1>\n`}${p.bodyHtml}
</main>
${footerHtml(p.meta.hostname)}
${[
  p.bodyHtml.includes(FLOWCHART_MARK) ? moduleScript(flowchartModulePath(p.webTag)) : "",
  p.bodyHtml.includes(`class="${TABLE_BLOCK}"`) ? moduleScript(tablesModulePath(p.webTag)) : "",
]
  .filter(Boolean)
  .join("\n")}
</body>
</html>`;
}

/**
 * The html rendition, framed: serving it at the page's own URL directly would
 * lose the meta tags, the pill and the sandbox — its scripts run under an
 * opaque origin inside the iframe.
 */
export function framedPageHtml(p: { meta: PageMeta; hasMd: boolean; rawUrl: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
${headHtml(p.meta)}
<style>${PAGE_CSS}${FRAME_CSS}</style>
</head>
<body>
${p.hasMd ? pillHtml(p.meta.pageUrl, "html") : ""}
<iframe class="raw-frame" src="${escapeHtml(p.rawUrl)}" sandbox="allow-scripts allow-popups" title="${escapeHtml(p.meta.title)}"></iframe>
</body>
</html>`;
}

/* ---------- The page's modules ---------- */

// What a page needs done in the reader's browser is done by a module the
// domain serves from its web directory, each on the pages that need it and
// on no other. A script tag that names an address, never a script written
// into the page: a page's policy (public.ts) runs these addresses and
// nothing else.

/** Where a domain serves the flowchart module of the web directory tagged
 *  `tag` (cloud-worker/web/flowchart-entry.ts): on pages whose markdown
 *  carries a ```mermaid flowchart, it swaps each code block for its drawn
 *  SVG. */
export const flowchartModulePath = (tag: string): string => `/__web/${tag}/flowchart.js`;

/** On the code block of a ```mermaid flowchart: what tells a page it has one. */
const FLOWCHART_MARK = "data-dk-flowchart";

/** Where a domain serves the tables module (cloud-worker/web/tables-entry.ts):
 *  on pages with a table, it keeps each table's header row in view while
 *  its rows are read. */
export const tablesModulePath = (tag: string): string => `/__web/${tag}/tables.js`;

/** The block every table is drawn in, and what tells a page it has one. In
 *  it are the box that scrolls the table sideways and, once the tables
 *  module has made it, the copy of the table's header row over it
 *  (`dk-table-over`, the module's). The names are the module's too: change
 *  both. */
const TABLE_BLOCK = "dk-table-block";
const TABLE_SCROLL = "dk-table-scroll";

const moduleScript = (path: string): string => `<script type="module" src="${path}"></script>`;

/* ---------- Styles ---------- */

// The reading page, in the app's own theme (theme.ts: tokens.css and the
// bundled faces, light and dark from the visitor's preference). The rules
// below restate the app's DOCUMENT rules (App.css: the editor's type, rhythm,
// links, quotes, code, tables and figures) for
// marked's plain HTML, so a published note and the note in the app read as
// one document. The chrome around the document — the MD/HTML pill, the
// footer — is the app's UI face at its UI sizes.
const PAGE_CSS = `${PAGE_THEME}
* { box-sizing: border-box; }
/* The document flows vertically and never scrolls sideways — like the app's
   editor canvas. Wide blocks (code, tables) scroll within themselves. */
html, body { margin: 0; padding: 0; background: var(--sheet); overflow-x: hidden; }
/* Cut off, not scrolled: a body that could scroll is what anything stuck to
   the top of the window (a table's header row) would stick to instead, and
   it never scrolls. A browser that does not know the word keeps the line
   above. */
body { overflow-x: clip; }
/* Sticky footer: the body fills the viewport and the footer rides its bottom
   edge. */
body {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  color: var(--text-1);
  font-family: var(--font-ui);
  font-size: var(--fs-md);
  line-height: 1.5;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
}
::selection { background: var(--selection); }
/* The document: the app's 680px column plus its side padding, sans text at
   the text size, headings at fixed sizes. */
main.doc {
  width: 100%;
  max-width: calc(var(--doc-measure) + 128px);
  margin: 0 auto;
  padding: 64px 64px 96px;
  font-family: var(--font-text);
  font-size: var(--doc-size);
  line-height: var(--doc-leading);
}
@media (max-width: 720px) {
  main.doc { padding: 40px 24px 72px; }
}
.doc h1, .doc h2, .doc h3, .doc h4, .doc h5, .doc h6 {
  margin: 0;
  padding: 0;
  font-family: var(--font-heading);
  font-weight: var(--doc-heading-weight);
  color: var(--text-1);
}
.doc h1 { font-size: var(--doc-h1); line-height: 1.15; letter-spacing: var(--doc-h1-track); margin: 1.5em 0 0.45em; }
.doc h2 { font-size: var(--doc-h2); line-height: 1.25; letter-spacing: var(--doc-h2-track); margin: 2.1em 0 0.4em; }
.doc h3, .doc h4, .doc h5, .doc h6 { font-family: var(--font-text); font-weight: 600; }
.doc h3 { font-size: var(--doc-h3); line-height: 1.35; letter-spacing: var(--doc-h3-track); margin: 1.9em 0 0.35em; }
.doc h4 { font-size: var(--doc-h4); line-height: 1.45; margin: 1.6em 0 0.25em; }
.doc h5, .doc h6 { font-size: var(--doc-h5); line-height: 1.45; margin: 1.4em 0 0.2em; }
.doc h6 { font-weight: 500; color: var(--text-2); }
.doc :is(h1, h2, h3) code { font-size: 0.8em; }
.doc > :first-child, .doc > :is(h1, h2, h3, h4, h5, h6) + * { margin-top: 0; }
.doc p { margin: 1.15em 0; padding: 0; }
.doc strong { font-weight: 600; }
.doc ul, .doc ol { margin: 1.15em 0; padding-left: 1.855em; }
.doc li ul, .doc li ol { margin: 0; }
.doc li + li, .doc li > ul, .doc li > ol { margin-top: 0.5em; }
.doc li > p { margin: 0; }
.doc input[type="checkbox"] { accent-color: var(--accent); margin: 0 0.45em 0 0; }
.doc li:has(> input[type="checkbox"]) { list-style: none; margin-left: -1.2em; }
/* Quotes: a quiet 3px bar; the words stay in the body ink. */
.doc blockquote {
  margin: 0.8em 0;
  padding: 0.1em 1em;
  border-left: 3px solid var(--quote-bar);
}
.doc blockquote p { margin: 0.3em 0; }
/* Callouts: the app's box (App.css "Callouts") — a tint with a hairline
   edge in the kind's colour, the title in the UI face and the kind's ink,
   the body in the text's own size and ink. */
.callout-note { --co: var(--callout-note); --co-tint: var(--callout-note-tint); }
.callout-tip { --co: var(--callout-tip); --co-tint: var(--callout-tip-tint); }
.callout-important { --co: var(--callout-important); --co-tint: var(--callout-important-tint); }
.callout-warning { --co: var(--callout-warning); --co-tint: var(--callout-warning-tint); }
.callout-caution { --co: var(--callout-caution); --co-tint: var(--callout-caution-tint); }
.doc .callout {
  margin: 1.4em 0;
  padding: 0.8em 1.1em 0.9em 1.05em;
  border-radius: var(--r-lg);
  background: var(--co-tint);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--co) 13%, transparent);
}
.doc .callout-title {
  display: flex;
  align-items: center;
  gap: 0.42em;
  margin: 0 0 0.4em;
  color: var(--co);
  font-family: var(--font-ui);
  font-size: 0.9em;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: 0.005em;
}
.doc .callout-icon { width: 1.12em; height: 1.12em; flex: none; }
.doc .callout-body > p { margin: 0.55em 0; }
.doc .callout-body > :first-child { margin-top: 0; }
.doc .callout-body > :last-child { margin-bottom: 0; }
.doc .callout code { background: color-mix(in srgb, var(--co) 11%, transparent); }
.doc .callout pre { background: color-mix(in srgb, var(--sheet) 70%, transparent); }
.doc .callout pre code { background: none; }
@media (max-width: 720px) {
  .doc .callout { padding: 0.7em 0.9em 0.8em; }
}
/* Links: the accent as text, underlined on hover only. */
.doc a {
  color: var(--link);
  text-decoration: none;
  text-underline-offset: 0.2em;
  text-decoration-thickness: 1px;
}
.doc a:hover { text-decoration-line: underline; }
/* Code: a small warm pill inline; a plain tinted box for a block. */
.doc code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  padding: 0.1em 0.3em;
  border-radius: 3px;
  color: var(--code-ink);
  background: var(--code-inline-bg);
}
.doc pre {
  margin: 0.6em 0;
  padding: 0.75rem 0.9rem;
  border-radius: 6px;
  background: var(--code-bg);
  overflow-x: auto;
}
.doc pre code { padding: 0; border-radius: 0; background: none; font-size: 0.875em; line-height: 1.5; }
.doc img { max-width: 100%; vertical-align: bottom; border-radius: 4px; }
.doc hr { border: none; border-top: 1px solid var(--border-strong); margin: 1.4em 0; }
/* Figures: a drawing or a flowchart (the page's module swaps it in for its
   fenced code block) fills the column: its 760 frame scales to fit. Their
   words are the UI face, as in the app. */
.doc .dk-drawing, .doc .dk-flowchart { margin: 0.6em 0; }
.doc .dk-drawing > svg, .doc .dk-flowchart > svg { display: block; width: 100%; height: auto; font-family: var(--font-ui); }
/* Drive files (pageFiles.ts), drawn as the app's embeds and chips are
   (src/styles/driveEmbed.css), each in its kind's colour (--k). A picture,
   a video and a preview fill up to the column at their own ratio; the card
   and the audio line have one size each. */
${KIND_COLOURS}
.doc .dk-drive { position: relative; margin: 0.8em 0; }
.doc .dk-drive-picture a { display: inline-block; max-width: 100%; }
.doc .dk-drive-picture img { display: block; max-width: 100%; height: auto; }
.doc .dk-drive-video video { display: block; width: 100%; height: auto; border-radius: 6px; background: #000; }
.doc .dk-drive-ic { flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.doc .dk-drive-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3em;
  padding: 0 0.35em;
  border-radius: 4px;
  background: color-mix(in srgb, var(--k) 9%, transparent);
  color: var(--text-1);
  vertical-align: baseline;
}
.doc .dk-drive-chip .dk-drive-ic { width: 0.95em; height: 0.95em; color: var(--k); }
.doc .dk-drive-chip:hover { background: color-mix(in srgb, var(--k) 16%, transparent); text-decoration: none; }
.doc .dk-drive-v {
  font-family: var(--font-ui);
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--text-2);
}
.doc .dk-drive-v.is-on {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--raised) 88%, transparent);
  box-shadow: 0 0 0 1px var(--border);
}
.doc .dk-drive-card, .doc .dk-drive-audio {
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: 520px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--raised);
  font-family: var(--font-ui);
}
.doc .dk-drive-audio { flex-wrap: wrap; }
.doc .dk-drive-audio audio { width: 100%; height: 36px; }
.doc .dk-drive-row { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--k); }
.doc .dk-drive-audio .dk-drive-ic { width: 16px; height: 16px; }
.doc .dk-drive-tile {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 40px;
  height: 48px;
  border: 1px solid color-mix(in srgb, var(--k) 24%, transparent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--k) 11%, transparent);
  color: var(--k);
}
.doc .dk-drive-tile .dk-drive-ic { width: 18px; height: 18px; }
.doc .dk-drive-ext { max-width: 100%; overflow: hidden; font-size: 9px; font-weight: 600; line-height: 1; letter-spacing: 0.02em; }
.doc .dk-drive-words { display: flex; flex: 1; flex-direction: column; min-width: 0; }
.doc .dk-drive-name { overflow: hidden; color: var(--text-1); font-size: var(--fs-md); font-weight: 500; white-space: nowrap; text-overflow: ellipsis; }
.doc .dk-drive-line { color: var(--text-3); font-size: var(--fs-sm); }
.doc .dk-drive-acts { display: flex; flex: none; gap: 6px; }
.doc .dk-drive-btn {
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-1);
  font-size: var(--fs-sm);
}
.doc .dk-drive-btn:hover { background: var(--hover); text-decoration: none; }
@media (max-width: 520px) {
  .doc .dk-drive-card { flex-wrap: wrap; }
  .doc .dk-drive-acts { width: 100%; justify-content: flex-end; }
}
/* Tables: as wide as their content, a step smaller than the text, warm
   hairlines and a tinted header row in the body weight; a cell wraps past
   42ch. A table too wide for the column is squeezed, its cells wrapping
   between words, until every column is down to its longest word; from
   there it scrolls sideways in a box of its own. A word is only ever
   broken in a cell that is as wide as a cell gets. That box and the copy
   of the header row that the page's tables module lays over the table
   (below) are in one block, a grid of one cell, so the copy takes no room
   of its own. */
.doc .dk-table-block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  margin: calc(0.6em + 16px) 0 calc(0.6em + 10px);
  font-size: 0.94em;
  line-height: 1.45;
}
.doc .dk-table-block > * { grid-area: 1 / 1; }
.doc .dk-table-scroll { overflow-x: auto; }
.doc table { border-collapse: collapse; margin: 0; width: max-content; max-width: 100%; }
/* A table with stored column widths takes them from its colgroup. */
.doc table.dk-cols { table-layout: fixed; }
.doc th, .doc td { border: 1px solid var(--table-rule); padding: 6px 10px; text-align: left; vertical-align: top; }
/* A column set to the middle or the right in the note: the renderer says
   so on each of its cells, and the rule above would win over that. */
.doc :is(th, td)[align="center"] { text-align: center; }
.doc :is(th, td)[align="right"] { text-align: right; }
.doc table:not(.dk-cols) :is(th, td) { max-width: 42ch; overflow-wrap: break-word; }
.doc th { background: var(--table-head); font-weight: inherit; }
/* A colour or a stripe (the renderer says which on each cell it is on) is
   drawn over the cell's ground, as the app draws it (src/styles/table.css). */
.doc :is(th, td)[${STRIPED_ATTR}] { background-image: linear-gradient(var(--table-stripe), var(--table-stripe)); }
.doc :is(th, td)[${COLOUR_ATTR}] { background-image: linear-gradient(var(--dk-tint), var(--dk-tint)); }
${TABLE_COLOURS.map((colour) => `.doc [${COLOUR_ATTR}="${colour}"] { --dk-tint: var(--table-${colour}); }`).join("\n")}
/* The copy of a table's header row (cloud-worker/web/tables-entry.ts), over
   the table: it sticks to the top of the window by the page's own layout,
   for as long as its table's block is there to stick in, and is shown once
   the row itself is past the top. It is cut off at the table's sides; the
   copy in it, a table of that one row with the columns as wide as they
   were measured, is moved sideways with the table. The reader's pointer
   and selection go to what is under it. */
.doc .dk-table-over {
  position: sticky;
  top: 0;
  z-index: 1;
  align-self: start;
  justify-self: start;
  max-width: 100%;
  overflow-x: clip;
  visibility: hidden;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
  background: var(--sheet);
  box-shadow: 0 6px 8px -6px var(--table-head-shadow);
}
.doc .dk-table-over.is-stuck { visibility: visible; }
.doc .dk-table-over > table { table-layout: fixed; max-width: none; }
@media print { .doc .dk-table-over { display: none; } }
/* ---- The page's own chrome, floating over the document ---- */
/* MD/HTML version pill (only rendered when a page has both versions), pinned
   top-right: the app's segmented control — a tinted track, the chosen side
   lifted — on a frosted float. */
.page-top {
  position: fixed;
  top: 14px;
  right: 14px;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 8px;
}
.view-pill {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--raised) 82%, transparent);
  box-shadow: var(--shadow-card), 0 0 0 1px var(--border);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}
.view-seg {
  padding: 4px 10px;
  border-radius: var(--r-sm);
  font-size: var(--fs-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
  text-decoration: none;
  transition: background var(--dur-fast), color var(--dur-fast);
}
.view-seg:hover { color: var(--text-1); }
.view-seg.is-active { background: var(--hover); color: var(--text-1); }
footer {
  width: 100%;
  max-width: 1080px;
  margin: auto auto 0;
  padding: 24px 64px 44px;
  font-size: var(--fs-sm);
  color: var(--text-3);
  text-align: center;
}
footer a { color: var(--text-2); text-decoration: none; }
footer a:hover { color: var(--accent); }
`;

/* The framed rendition: it owns the whole viewport; only the pill floats
   above it. A rendition paints its own page on white, as it
   does in the app. */
const FRAME_CSS = `
html, body { height: 100%; overflow: hidden; }
.raw-frame {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--html-page);
}
`;
