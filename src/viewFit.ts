// Whether a custom view fits its note (docs/views.md): the check every
// Markdown write answers, the CLI's "custom view, no longer fits" and the
// app's dot all come from here, so they always agree. Pure: no DOM, so the
// worker runs it as the apps do.
//
// It never draws. It reads the note's outline, the structure every app
// draws a note with, from the Markdown in one pass, and matches the view's
// selectors against it. A note with no view is never read here.

import { Lexer, type Token, type Tokens } from "marked";
import { parseCalloutMarker } from "./calloutTypes";
import { stripComments } from "./criticMarkup";
import { isDrawingLanguage } from "./drawingSvg";
import { isFlowchart, isMermaidLanguage } from "./flowchart/kind";
import { splitFrontmatter } from "./frontmatter";
import { readView, type View, type ViewRule } from "./viewFile";
import { PART_COMMENT, PART_NAME, STRUCTURE_CLASS, selectAll, type ViewNode } from "./viewSelector";

/** The note's outline, and what its part comments get wrong. `title` is
 *  the document's name. The tags are there with none in them: each app
 *  shows a note's tags as its settings say, so nothing reads them here. */
export function noteOutline(file: string, title: string): { root: ViewNode; problems: string[] } {
  const md = stripComments(splitFrontmatter(file).body).replace(/\r\n?/g, "\n");
  const tokens = blocksOf(md);
  const problems: string[] = [];
  const root = node("div", ["note"], null);
  leaf("div", root, title).classes.push("title");
  node("div", ["tags"], root);
  let header: ViewNode | null = null;
  const open: ViewNode[] = [];
  // The part comment waiting for its block: the name as written, and the
  // part it gives (null for a name that is not a part's).
  let marked: string | null = null;
  let part: string | null = null;

  for (const token of tokens) {
    if (token.type === "space" || token.type === "def") continue;
    if (token.type === "html") {
      const m = PART_COMMENT.exec(token.raw.trim());
      if (m) {
        if (marked !== null) problems.push(`Two part comments stand one above the other ("${marked}" and "${m[1]}"): a block has one name.`);
        marked = m[1];
        part = partName(m[1], problems);
      } else {
        // Other markup is a block of its own, drawn as nothing: a part
        // above it names it, as the editor does.
        marked = part = null;
      }
      continue;
    }
    if (token.type === "heading") {
      const level = (token as Tokens.Heading).depth;
      while (open.length && levelOf(open[open.length - 1]) >= level) open.pop();
      const holder = open.length ? bodyOf(open[open.length - 1]) : root;
      const section = node("section", [`level-${level}`, ...(part ? [part] : [])], holder);
      leaf(`h${level}`, section, (token as Tokens.Heading).text);
      node("div", ["body"], section);
      open.push(section);
      marked = part = null;
      continue;
    }
    let holder: ViewNode;
    if (open.length) holder = bodyOf(open[open.length - 1]);
    else holder = header ??= node("header", [], root);
    const made = block(token, holder);
    if (made && part) made.classes.push(part);
    marked = part = null;
  }
  if (marked !== null) problems.push(`"<!-- part: ${marked} -->" names the block under it, and there is none.`);
  return { root, problems };
}

function partName(name: string, problems: string[]): string | null {
  if (!PART_NAME.test(name)) {
    problems.push(`"${name}" is not a part's name: a part is named in lower-case letters, digits and hyphens, as in <!-- part: launch-stats -->.`);
    return null;
  }
  if (STRUCTURE_CLASS.test(name)) {
    problems.push(`"${name}" is a name Doklin gives the note's structure, so a part cannot be called that.`);
    return null;
  }
  return name;
}

function node(tag: string, classes: string[], parent: ViewNode | null): ViewNode {
  const n: ViewNode = { tag, classes, attrs: {}, children: [], parent, text: "" };
  parent?.children.push(n);
  return n;
}

function leaf(tag: string, parent: ViewNode, text: string): ViewNode {
  const n = node(tag, [], parent);
  n.text = text;
  return n;
}

const levelOf = (section: ViewNode): number => Number(section.classes[0].slice("level-".length));
const bodyOf = (section: ViewNode): ViewNode => section.children[1];

/** A block of the note, as every app draws it. */
function block(token: Token, parent: ViewNode): ViewNode | null {
  switch (token.type) {
    case "paragraph":
    case "text":
      return leaf("p", parent, (token as Tokens.Paragraph | Tokens.Text).text);
    case "list": {
      const list = token as Tokens.List;
      const n = node(list.ordered ? "ol" : "ul", [], parent);
      for (const item of list.items) {
        const li = node("li", item.task ? ["task"] : [], n);
        if (item.task) li.attrs["data-checked"] = item.checked ? "true" : "false";
        for (const t of item.tokens) if (t.type !== "checkbox") block(t, li);
      }
      return n;
    }
    case "blockquote": {
      const quote = token as Tokens.Blockquote;
      const nl = quote.text.indexOf("\n");
      // Only a quote of the note's own is a callout, as on GitHub: not one
      // in a list or another quote.
      const top = parent.tag === "header" || parent.classes.includes("body");
      const callout = top ? parseCalloutMarker(nl === -1 ? quote.text : quote.text.slice(0, nl)) : null;
      if (callout) {
        const n = node("div", ["callout", `callout-${callout.kind}`], parent);
        const body = node("div", ["callout-body"], n);
        if (nl !== -1) for (const t of blocksOf(quote.text.slice(nl + 1))) block(t, body);
        return n;
      }
      const n = node("blockquote", [], parent);
      for (const t of quote.tokens) block(t, n);
      return n;
    }
    case "code": {
      const code = token as Tokens.Code;
      const lang = code.lang ?? "";
      const drawn = isDrawingLanguage(lang) || (isMermaidLanguage(lang) && isFlowchart(code.text));
      return leaf(drawn ? "figure" : "pre", parent, drawn ? "" : code.text);
    }
    case "table": {
      const table = token as Tokens.Table;
      const n = node("div", ["table"], parent);
      const t = node("table", [], n);
      const head = node("tr", [], t);
      for (const cell of table.header) leaf("th", head, cell.text);
      for (const row of table.rows) {
        const tr = node("tr", [], t);
        for (const cell of row) leaf("td", tr, cell.text);
      }
      return n;
    }
    case "hr":
      return leaf("hr", parent, "");
    default:
      return null;
  }
}

/** The blocks of Markdown, without lexing what is inside them: the outline
 *  needs block kinds and words, and inline lexing is most of marked's time
 *  (a 1,000-row table: 1.2 ms against 4 ms). */
function blocksOf(md: string): Token[] {
  return new Lexer({ gfm: true }).blockTokens(md);
}

/** What a node holds, as written: a leaf's Markdown, a container's
 *  leaves joined. Only `expect` asks, and only of what it picks. */
function textOf(n: ViewNode): string {
  return n.children.length ? n.children.map(textOf).filter(Boolean).join(" ") : n.text;
}

/** Text as it reads: links and images by their words, marks left out. */
const plain = (md: string): string =>
  md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\s)[*_]+|[*_]+(?=\s|$)/g, "$1");

const wordsIn = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/* ---------- The check ---------- */

/** What no longer fits, one sentence each; none when the view fits. */
export function viewFit(view: View, file: string, title: string): string[] {
  const { root, problems } = noteOutline(file, title);
  const named = new Set<string>();
  const walk = (n: ViewNode) => {
    for (const c of n.classes) named.add(c);
    n.children.forEach(walk);
  };
  walk(root);
  for (const part of view.parts)
    if (!named.has(part)) problems.push(`The view styles "${part}", but no block is named ${part}. Put <!-- part: ${part} --> on the line above the block it belongs to.`);
  for (const rule of view.rules) problems.push(...ruleProblems(rule, root));
  return [...new Set(problems)];
}

/** Whether a view file fits a note (`title`: the document's name): the
 *  sentence the reader refuses it with, or what `viewFit` finds. */
export function fitOf(viewText: string, file: string, title: string): string[] {
  const read = readView(viewText);
  return read.ok ? viewFit(read.view, file, title) : [read.problem];
}

const isSection = (n: ViewNode) => n.tag === "section";
const what = (n: ViewNode): string => {
  if (n.classes.includes("title")) return "the title";
  if (n.classes.includes("table")) return "a table";
  if (n.classes.includes("callout")) return "a callout";
  if (n.classes.includes("body")) return "a section's body";
  if (n.classes.includes("note")) return "the note";
  return `a <${n.tag}>`;
};

/** Whether an island may stand beside `n`: a block or a section, never
 *  the note, the title, the header, a body, or an item, a row or a cell or
 *  what is in one. What the fit check says and what the editor draws. */
export function islandStands(n: ViewNode): boolean {
  const p = n.parent;
  if (!p || n.classes.includes("title") || n.tag === "header" || n.classes.includes("body")) return false;
  return p.tag !== "li" && p.tag !== "tr" && !["li", "tr", "td", "th"].includes(n.tag);
}

function ruleProblems(rule: ViewRule, root: ViewNode): string[] {
  const named = `<${rule.kind} for="${rule.for}">`;
  const picked = selectAll(root, rule.selectors);
  if (picked.length === 0) return [`${named} matches nothing in the note.`];
  switch (rule.kind) {
    case "tabs": {
      const wrong = picked.find((n) => !isSection(n));
      if (wrong) return [`${named} matches ${what(wrong)}, not a section: tabs are made of the sections under a section.`];
      const bare = picked.find((n) => !bodyOf(n).children.some(isSection));
      return bare ? [`${named} matches a section with no sections under it to make tabs of.`] : [];
    }
    case "toggle": {
      const wrong = picked.find((n) => !isSection(n));
      return wrong ? [`${named} matches ${what(wrong)}, not a section: what opens and closes is a section.`] : [];
    }
    case "values": {
      const wrong = picked.find((n) => !n.classes.includes("table") && n.tag !== "ul" && n.tag !== "ol");
      return wrong ? [`${named} matches ${what(wrong)}: it reads the numbers of a table or a list.`] : [];
    }
    case "island": {
      const wrong = picked.find((n) => !islandStands(n));
      return wrong ? [`${named} matches ${what(wrong)}: an island stands beside a block or a section.`] : [];
    }
    case "expect": {
      const out: string[] = [];
      const where = `"${rule.for}"`;
      if (rule.maxItems !== null && picked.length > rule.maxItems)
        out.push(`${where} holds at most ${rule.maxItems} ${rule.maxItems === 1 ? "item" : "items"} in this view; the note has ${picked.length}.`);
      if (rule.maxWords !== null) {
        const over = picked.map((n) => plain(textOf(n)).trim()).filter((text) => wordsIn(text) > rule.maxWords!);
        if (over.length) {
          const first = over[0];
          const shown = first.length > 80 ? `${first.slice(0, 77)}…` : first;
          const more = over.length > 1 ? ` ${over.length - 1} more ${over.length === 2 ? "is" : "are"} over too.` : "";
          out.push(`${where} holds at most ${rule.maxWords} ${rule.maxWords === 1 ? "word" : "words"} in this view. "${shown}" has ${wordsIn(first)}.${more}`);
        }
      }
      return out;
    }
  }
}
