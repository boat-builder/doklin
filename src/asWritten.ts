// A note written back as it was written.
//
// The editor reads a note into ProseMirror nodes and writes it back from
// them, and left alone remark writes every block in its own spelling: `*`
// lists with a blank line between items, padded tables, `snake\_case`. A
// note an agent wrote changed all over at its first edit. Here the editor
// keeps what it read (docs/architecture.md *A note as it was written*):
//
// - **Read** (`ReadingState`). Each block at the note's top level is
//   remembered with the text it was read from, keyed by the node made of
//   it; so is each item of a top-level list and each row of a top-level
//   table. Nodes never change, so a node still in the document is a block
//   nobody edited.
// - **Write** (`WritingState`, `writeNote`). Such a block is written as that
//   text, byte for byte, with the blank lines the file had between it and a
//   neighbour read with it. An edited block in the place of one of the same
//   kind keeps the lines around it too. An edited list keeps its untouched
//   items as read, an edited compact table its untouched rows.
// - **Fresh writes** keep the note's spelling: a list its marker and its
//   tightness, a new list the marker of the note's first list (`-` for a
//   note with none), a table compact or aligned as read (`aligned`,
//   src/tableMarkdown.ts), a rule `---`, and no backslash the Markdown does
//   not need (`needless`).
// - **What a reader changed** on the way in (a link shown where its file is
//   now, a person's name now, a pasted link made to lead from here) says so
//   (`markRewritten`), and a block holding it is never kept: the save writes
//   it as the editor holds it. A block holding a reference link (`[a][b]`)
//   or a definition is marked so before the readers run: Milkdown makes a
//   reference a link written whole and drops the definitions.
// - Every block is still made into the Markdown tree, so what a save gathers
//   from it (the records of links and people) is gathered whether it is kept
//   or not. A kept block is only not formatted again, which makes a save of
//   a long note cheaper, not dearer. Nothing here runs as somebody types.

import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { createTimer } from "@milkdown/kit/ctx";
import {
  ParserReady,
  SerializerReady,
  editorStateTimerCtx,
  parserCtx,
  remarkCtx,
  remarkStringifyOptionsCtx,
  schemaCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import { bulletListSchema, orderedListSchema, remarkMarker } from "@milkdown/kit/preset/commonmark";
import { Fragment, Mark, type Node as ProseNode, type Schema, type TagParseRule } from "@milkdown/kit/prose/model";
import { ParserState, SerializerState, type MarkdownNode } from "@milkdown/kit/transformer";
import { $remark } from "@milkdown/kit/utils";
import { defaultHandlers } from "mdast-util-to-markdown";
import { gfmTableToMarkdown } from "mdast-util-gfm-table";
import { PART_MD } from "./viewSections";

/* ---------- The trees ---------- */

type Point = { offset?: number; column?: number };
/** A node of the Markdown tree, read or about to be written. */
export type Md = {
  type: string;
  value?: unknown;
  children?: Md[];
  position?: { start?: Point; end?: Point };
  data?: Record<string, unknown>;
  [field: string]: unknown;
};
/** mdast-util-to-markdown's state, as much of it as is used here. */
type State = {
  options: Record<string, unknown> & { bullet?: string; bulletOrdered?: string; rule?: string };
  bulletLastUsed: string | undefined;
  indexStack: number[];
  join: ((left: Md, right: Md, parent: Md, state: State) => boolean | number | null | undefined | void)[];
  enter: (name: string) => () => void;
  handle: (node: Md, parent: Md | undefined, state: State, info: Info) => string;
  createTracker: (info: Info) => { move: (value: string) => string; current: () => Record<string, unknown> };
  containerPhrasing: (node: Md, info: Info) => string;
};
type Info = { before: string; after: string; [field: string]: unknown };
type Handle = (node: Md, parent: Md | undefined, state: State, info: Info) => string;

/** Said on a node of the tree by a reader that made it say other than the
 *  file did (a link shown where its file is now, a person's name now). */
const REWRITTEN = "dkRewritten";
/** Said on a node of the tree being written: the editor's node it is made of. */
const MADE_OF = "dkMadeOf";

/** Mark a node of the read tree as one a reader changed: the block holding
 *  it is written as the editor holds it, never as the file had it. */
export function markRewritten(node: object): void {
  const said = node as { data?: Record<string, unknown> };
  said.data = { ...said.data, [REWRITTEN]: true };
}

/* ---------- What a node was read from ---------- */

/** A note as one parse read it: its text, and its top-level blocks in order
 *  with where each is in the text. `keep` is false for a block that must be
 *  written fresh even when untouched. */
type Read = { text: string; blocks: { node: ProseNode; from: number; to: number; keep: boolean }[] };

/** A table's rows as read: what its delimiter row said, and its alignments
 *  then (a row written as read only goes under the same delimiter). */
type TableRead = { delimiter: string; align: (string | null)[]; node: ProseNode };

type Source =
  | { kind: "block"; read: Read; index: number }
  | { kind: "item"; text: string; list: ProseNode; index: number }
  | { kind: "row"; line: string; table: TableRead; index: number };

const sources = new WeakMap<ProseNode, Source>();

/** The item or row `index` of `parent` as it was read: its own, or, for
 *  one made since, that of the one read in its place when the two are the
 *  same (an edit undone). */
function partAsRead(parent: ProseNode, index: number): Source | undefined {
  const node = parent.child(index);
  const own = sources.get(node);
  if (own) return own;
  const step = index > 0 ? -1 : 1;
  const near = index + step < parent.childCount ? sources.get(parent.child(index + step)) : undefined;
  if (!near || near.kind === "block") return undefined;
  const read = near.kind === "item" ? near.list : near.table.node;
  const at = near.index - step;
  if (at < 0 || at >= read.childCount) return undefined;
  const instead = read.child(at);
  return sameBlock(node, instead) ? sources.get(instead) : undefined;
}

/** The row `index` of a table as it was read, while it is the same row, or
 *  null: its line, and what its table's delimiter row said. The table
 *  writer asks this of each row (src/tableMarkdown.ts). */
export function rowAsRead(table: ProseNode, index: number): { line: string; table: TableRead } | null {
  const source = partAsRead(table, index);
  return source?.kind === "row" ? source : null;
}

const spanOf = (node: Md): { from: number; to: number } | null => {
  const from = node.position?.start?.offset;
  const to = node.position?.end?.offset;
  return typeof from === "number" && typeof to === "number" && to >= from ? { from, to } : null;
};

/** Whether a block may be written as the file has it: no reader changed
 *  what it says, and no link of it is a reference to a definition. */
function keepable(node: Md): boolean {
  if (node.data?.[REWRITTEN]) return false;
  if (node.type === "linkReference" || node.type === "imageReference" || node.type === "definition") return false;
  return (node.children ?? []).every((child) => keepable(child));
}

/** Says on every block holding a reference (`[a][b]`, `[a][]`, `[a]`,
 *  `![a][b]`) or a definition (`[b]: https://…`) that a reader changes it:
 *  Milkdown makes each reference a link on the way in and drops the
 *  definitions, so a save writes links whole and never a definition. Run
 *  on the tree as parsed, before the readers. */
function markReferences(node: Md, holders: Md[] = []): void {
  if (node.type === "linkReference" || node.type === "imageReference" || node.type === "definition") {
    for (const holder of holders) markRewritten(holder);
    return;
  }
  if (!node.children) return;
  if (node.type !== "root") holders.push(node);
  for (const child of node.children) markReferences(child, holders);
  if (node.type !== "root") holders.pop();
}

/** Gives a block of the note's top level that a reader made anew (Crepe
 *  makes a picture alone in its paragraph an `image-block`, with no place
 *  in the file) the place of the block it was made of: when it alone stands
 *  between two blocks with theirs, and one block was read between them. */
function placeMadeAnew(root: Md, read: Md[]): void {
  const kids = root.children ?? [];
  const index = new Map(read.map((node, i) => [node, i]));
  for (let i = 0; i < kids.length; i++) {
    if (kids[i].position) continue;
    const before = i > 0 ? index.get(kids[i - 1]) : -1;
    const after = i + 1 < kids.length ? index.get(kids[i + 1]) : read.length;
    if (before === undefined || after === undefined || after - before !== 2) continue;
    const was = read[before + 1];
    if (!was.position) continue;
    kids[i].position = was.position;
    if (was.data?.[REWRITTEN]) markRewritten(kids[i]);
    index.set(kids[i], before + 1);
  }
}

/** Whether a tree's places are `text`'s: its root ends where the text
 *  does. A tree read from other words (a wrapper that changed the text
 *  before parsing and did not take the places back) does not, and nothing
 *  may then be read off the text at its places. */
const placedIn = (tree: Md, text: string): boolean => tree.position?.end?.offset === text.length;

/** The text from the start of the line `offset` is on. */
const lineFrom = (text: string, offset: number): number => text.lastIndexOf("\n", offset - 1) + 1;

/** Whether a read's blocks stand where a file's can: each inside the text,
 *  after the one before it, and not empty. With `placedIn`, what keeps a
 *  save from writing wrong words when a reader moved the places under the
 *  tree (as the comments' shield once did): the note is then written whole. */
function placesHold(read: Read): boolean {
  let end = 0;
  for (const block of read.blocks) {
    if (block.from < end || block.to <= block.from || block.to > read.text.length) return false;
    end = block.to;
  }
  return true;
}

type Span = { from: number; to: number };
const within = (span: Span | null, block: Span): span is Span =>
  !!span && span.from >= block.from && span.to <= block.to && span.to > span.from;

/** The items of a top-level list and the rows of a top-level table, each
 *  with what it was read from, when the tree's and the editor's agree. A
 *  part (src/viewSections.ts) is the block it names: its list's items and
 *  its table's rows are read so too. */
function readParts(made: ProseNode, node: Md, text: string, block: Span): void {
  const kids = node.children ?? [];
  if (made.childCount !== kids.length) return;
  if (node.type === PART_MD) {
    if (kids.length === 1) readParts(made.child(0), kids[0], text, block);
    return;
  }
  if (node.type === "list") {
    // Items written as read stand where they stood: at the line's start.
    if (node.position?.start?.column !== 1) return;
    kids.forEach((item, i) => {
      const span = spanOf(item);
      if (within(span, block) && keepable(item))
        sources.set(made.child(i), { kind: "item", text: text.slice(span.from, span.to), list: made, index: i });
    });
    return;
  }
  if (node.type !== "table" || kids.length === 0) return;
  const head = spanOf(kids[0]);
  if (!head) return;
  const after = text.indexOf("\n", head.to);
  if (after < 0) return;
  const end = text.indexOf("\n", after + 1);
  const delimiter = text.slice(after + 1, end < 0 ? text.length : end).replace(/\r$/, "");
  const align = Array.isArray(node.align) ? (node.align as (string | null)[]) : [];
  const table: TableRead = { delimiter, align, node: made };
  kids.forEach((row, i) => {
    const span = spanOf(row);
    if (!within(span, block) || !keepable(row)) return;
    sources.set(made.child(i), { kind: "row", line: text.slice(lineFrom(text, span.from), span.to), table, index: i });
  });
}

/** The parser: Milkdown's, remembering what each block was read from. */
class ReadingState extends ParserState {
  constructor(schema: Schema) {
    super(schema);
    let text = "";
    let placed = false;
    // Milkdown's run, with the references found before its readers make
    // links of them.
    this.run = (remark, markdown) => {
      text = markdown;
      const tree = remark.parse(markdown);
      placed = placedIn(tree as Md, markdown);
      markReferences(tree as Md);
      const read = [...((tree as Md).children ?? [])];
      const made = remark.runSync(tree, markdown) as Md;
      placeMadeAnew(made, read);
      this.next(made as MarkdownNode);
      return this;
    };
    this.injectRoot = (root, type, attrs) => {
      this.openNode(type, attrs);
      const doc = this.top() as unknown as { content: ProseNode[] };
      const read: Read = { text, blocks: [] };
      const children: Md[] = [];
      for (const child of (root as Md).children ?? []) {
        const before = doc.content.length;
        this.next(child as MarkdownNode);
        const span = spanOf(child);
        if (doc.content.length !== before + 1 || !span) continue;
        read.blocks.push({ node: doc.content[before], ...span, keep: keepable(child) });
        children.push(child);
      }
      // Nothing is kept from a read whose places are not the file's.
      if (!placed || !placesHold(read)) return this;
      read.blocks.forEach((block, index) => {
        sources.set(block.node, { kind: "block", read, index });
        readParts(block.node, children[index], text, block);
      });
      return this;
    };
  }

  static make(schema: Schema, remark: Parameters<ParserState["run"]>[0]) {
    const state = new ReadingState(schema);
    return (text: string) => {
      state.run(remark, text);
      return state.toDoc();
    };
  }
}

/** The serializer: Milkdown's, saying on each block of the note's top level,
 *  the block a part names and each item of a list which of the editor's
 *  nodes it is made of. */
class WritingState extends SerializerState {
  constructor(schema: Schema) {
    super(schema);
    const next = this.next;
    /** What is being written into: blocks (the note, a list, a part) or a
     *  block's own content. */
    const blocks = () => {
      const top = this.top() as unknown as { type: string; children?: Md[] } | undefined;
      return top && (top.type === "root" || top.type === "list" || top.type === PART_MD) ? top : undefined;
    };
    const one = (into: { children?: Md[] }, node: ProseNode) => {
      const before = into.children?.length ?? 0;
      next(node);
      const made = into.children ?? [];
      if (made.length === before + 1) made[before].data = { ...made[before].data, [MADE_OF]: node };
    };
    this.next = (nodes) => {
      const into = blocks();
      // A block's content goes whole: a mark over several of its nodes (bold
      // around a link) is written once, from the nodes beside each.
      if (!into) next(nodes);
      else if (nodes instanceof Fragment) nodes.forEach((node) => one(into, node));
      else one(into, nodes);
      return this;
    };
    // The note's own blocks are written by `injectRoot`, past `next`.
    this.injectRoot = (type, content, props) => {
      this.openNode(type, undefined, props);
      return this.next(content);
    };
  }

  static make(schema: Schema, remark: Parameters<SerializerState["toString"]>[0]) {
    const state = new WritingState(schema);
    return (doc: ProseNode) => {
      const tree = state.run(doc).build() as unknown as Md;
      markDollars(tree);
      return remark.stringify(tree as never);
    };
  }
}

/* ---------- Writing the note's blocks ---------- */

const madeOf = (node: Md): ProseNode | undefined => node.data?.[MADE_OF] as ProseNode | undefined;

const BLANK = /^[ \t]*\n[ \t\r\n]*$/;
const LEADING = /^[ \t\r\n]*$/;

/** Attrs that say nothing in the Markdown, by node: a list item's label is
 *  the editor's count (Milkdown numbers the items again on an edit), a
 *  heading's id is made from its words once the note is shown. */
const SILENT: Record<string, string[]> = { list_item: ["label"], heading: ["id"] };

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Whether two blocks write the same: an undone edit, a list numbered again. */
function sameBlock(a: ProseNode, b: ProseNode): boolean {
  if (a === b) return true;
  if (a.type !== b.type || !Mark.sameSet(a.marks, b.marks)) return false;
  if (a.isText) return a.text === b.text;
  const silent = SILENT[a.type.name] ?? [];
  for (const key of Object.keys(a.attrs)) if (!silent.includes(key) && !sameValue(a.attrs[key], b.attrs[key])) return false;
  if (a.childCount !== b.childCount) return false;
  for (let i = 0; i < a.childCount; i++) if (!sameBlock(a.child(i), b.child(i))) return false;
  return true;
}

/** Where a block of the note was read: in which read, at which index. */
type Place = { read: Read; index: number };

/** Each block's place: its own when it is the node read, else that of the
 *  block it stands in for: one of the same kind in the place of one read,
 *  between blocks still as read (an edited paragraph, an undone edit). */
function places(kids: Md[]): (Place | null)[] {
  const out: (Place | null)[] = kids.map((kid) => {
    const node = madeOf(kid);
    const source = node && sources.get(node);
    return source?.kind === "block" ? { read: source.read, index: source.index } : null;
  });
  let i = 0;
  while (i < kids.length) {
    if (out[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < kids.length && !out[j]) j++;
    // kids[i..j) stand between out[i - 1] and out[j].
    const left = i > 0 ? out[i - 1] : null;
    const right = j < kids.length ? out[j] : null;
    const read = left?.read ?? right?.read;
    if (read && (!left || !right || (left.read === right.read && right.index > left.index))) {
      const first = left ? left.index + 1 : right!.index - (j - i);
      const last = right ? right.index - 1 : first + (j - i) - 1;
      if (first >= 0 && last - first + 1 === j - i && last < read.blocks.length) {
        for (let k = i; k < j; k++) {
          const node = madeOf(kids[k]);
          if (node && node.type === read.blocks[first + k - i].node.type) out[k] = { read, index: first + k - i };
        }
      }
    }
    i = j;
  }
  return out;
}

/** The block's text as read, when it is written that way. */
function asRead(kid: Md, place: Place | null): string | null {
  if (!place) return null;
  const block = place.read.blocks[place.index];
  if (!block.keep) return null;
  const node = madeOf(kid);
  if (!node || !sameBlock(node, block.node)) return null;
  return place.read.text.slice(block.from, block.to);
}

/** What the file had between two blocks read one after the other: blank
 *  lines only. */
function gapRead(a: Place | null, b: Place | null): string | null {
  if (!a || !b || a.read !== b.read || b.index !== a.index + 1) return null;
  const gap = a.read.text.slice(a.read.blocks[a.index].to, a.read.blocks[b.index].from);
  return BLANK.test(gap) ? gap : null;
}

/** remark's own line between two blocks written fresh (its containerFlow). */
function between(left: Md, right: Md, parent: Md, state: State): string {
  let index = state.join.length;
  while (index--) {
    const result = state.join[index](left, right, parent, state);
    if (result === true || result === 1) break;
    if (typeof result === "number") return "\n".repeat(1 + result);
    if (result === false) return "\n\n<!---->\n\n";
  }
  return "\n\n";
}

const isEmptyParagraph = (node: Md) => node.type === "paragraph" && (node.children ?? []).length === 0;

/** A list that cannot follow a paragraph on the next line: its first item
 *  empty, or numbered from other than 1. */
function cannotInterrupt(node: Md): boolean {
  if (node.type !== "list") return false;
  const first = node.children?.[0];
  if (!first || (first.children ?? []).length === 0 || isEmptyParagraph(first.children![0])) return true;
  return node.ordered === true && typeof node.start === "number" && node.start !== 1;
}

/** A block whose text as read ran to the end of its file and may have been
 *  closed by it alone: a fence, raw HTML, a formula. */
const OPEN_AT_END = new Set(["code", "html", "math"]);

/** The marker a list written as read starts with. */
const markerOf = (node: Md, text: string): string | undefined =>
  node.type !== "list" ? undefined : node.ordered === true ? /^\d+([.)])/.exec(text)?.[1] : text.charAt(0);

/** The note's first bullet list's marker, which a new list takes. */
function noteBullet(node: Md): string | null {
  if (node.type === "list" && node.ordered !== true && typeof node.marker === "string" && BULLETS.has(node.marker)) return node.marker;
  for (const child of node.children ?? []) {
    const found = noteBullet(child);
    if (found) return found;
  }
  return null;
}

/**
 * The note's blocks as a save writes them: what the root's flow is, in
 * place of remark's `containerFlow`. A block still as read is that text,
 * and two read one after the other keep the blank lines between them.
 * src/linkMark.ts's root handler calls it, after the links are written.
 */
export function writeNote(tree: object, writing: unknown, around: unknown): string {
  const root = tree as Md;
  const state = writing as State;
  const info = around as Info;
  const kids = [...(root.children ?? [])];
  // The paragraph Milkdown keeps after a last list, table or code block is
  // no part of the note (it comes back whenever the note is read).
  while (kids.length > 0 && isEmptyParagraph(kids[kids.length - 1])) kids.pop();
  state.options.bullet = noteBullet(root) ?? state.options.bullet;
  const at = places(kids);
  const texts = kids.map((kid, i) => asRead(kid, at[i]));
  const gaps = kids.map((_, i) => (i === 0 ? null : gapRead(at[i - 1], at[i])));
  for (let i = 0; i < kids.length; i++) {
    // What only its file's end closed, with a block after it now.
    const place = at[i];
    const last = !!place && place.index === place.read.blocks.length - 1;
    if (texts[i] !== null && last && i < kids.length - 1 && OPEN_AT_END.has(kids[i].type)) texts[i] = null;
    if (i === 0) continue;
    const gap = gaps[i];
    // Right under a paragraph, with no blank line: only what can interrupt
    // one. The file's block could; an edited list may no longer.
    if (gap !== null && !/\n[ \t]*\n/.test(gap) && texts[i] === null && cannotInterrupt(kids[i])) gaps[i] = null;
    const text = texts[i];
    if (text === null || gaps[i] !== null) continue;
    // Under the blank line remark puts, a block as read must still read as
    // itself: never indented (code after a list or code would join it), and
    // never a list right after a list of its kind (the two would be one).
    const left = kids[i - 1];
    if (/^[ \t]/.test(text) || (left.type === "list" && kids[i].type === "list" && left.ordered === kids[i].ordered)) texts[i] = null;
  }

  const tracker = state.createTracker(info);
  const out: string[] = [];
  const first = at[0];
  if (first && first.index === 0) {
    const lead = first.read.text.slice(0, first.read.blocks[0].from);
    if (LEADING.test(lead)) out.push(tracker.move(lead));
  }
  state.indexStack.push(-1);
  kids.forEach((kid, i) => {
    state.indexStack[state.indexStack.length - 1] = i;
    if (i > 0) out.push(tracker.move(gaps[i] ?? between(kids[i - 1], kid, root, state)));
    const text = texts[i];
    out.push(tracker.move(text ?? state.handle(kid, root, state, { before: "\n", after: "\n", ...tracker.current() })));
    if (kid.type !== "list") state.bulletLastUsed = undefined;
    else if (text !== null) state.bulletLastUsed = markerOf(kid, text);
  });
  state.indexStack.pop();
  return out.join("");
}

/* ---------- Lists ---------- */

const BULLETS = new Set(["-", "*", "+"]);
const KEPT_ITEM = "dkItemAsRead";
const spread = (value: unknown) => value === true || value === "true";

/** A list: its own marker (the note's first list's for a new one), its
 *  items still as read written so. */
const writeList: Handle = (node, parent, state, info) => {
  const ordered = node.ordered === true;
  const before = { bullet: state.options.bullet, bulletOrdered: state.options.bulletOrdered };
  let marker: string;
  if (ordered) {
    marker = node.delimiter === ")" ? ")" : ".";
    state.options.bulletOrdered = marker;
  } else {
    marker = typeof node.marker === "string" && BULLETS.has(node.marker) ? node.marker : (state.options.bullet ?? "-");
    state.options.bullet = marker;
  }
  try {
    // remark takes the other marker right after a list with this one; an
    // item as read has this one, so then all are written fresh.
    const same = !(parent && state.bulletLastUsed === marker) && !opensWithRule(node);
    const start = typeof node.start === "number" ? node.start : 1;
    const list = madeOf(node);
    const items = node.children ?? [];
    const children = items.map((item, index) => {
      const made = madeOf(item);
      const source = list && made && list.childCount === items.length && list.child(index) === made ? partAsRead(list, index) : undefined;
      if (!same || source?.kind !== "item") return item;
      // An item as read keeps its marker: the list's, and in a numbered
      // list the number its place gives it.
      const said = /^(\d+)?([-*+.)])/.exec(source.text);
      if (!said || said[2] !== marker || (ordered && Number(said[1]) !== start + index)) return item;
      return { type: KEPT_ITEM, value: source.text };
    });
    return defaultHandlers.list({ ...node, children } as never, parent as never, state as never, info as never);
  } finally {
    state.options.bullet = before.bullet;
    state.options.bulletOrdered = before.bulletOrdered;
  }
};

/** remark's other case for a different bullet: an item that opens with a
 *  rule of the same character. */
const opensWithRule = (node: Md) => (node.children ?? []).some((item) => item.children?.[0]?.type === "thematicBreak");

/** A list as the editor holds it, written with what the file said of it:
 *  its marker, and whether it is tight. Every item of a tight list is
 *  tight: an item with a blank line in it would make the list loose. */
function writeListNode(state: SerializerState, node: ProseNode, ordered: boolean): void {
  const loose = spread(node.attrs.spread);
  state.openNode("list", undefined, {
    ordered,
    spread: loose,
    ...(ordered ? { start: node.attrs.order ?? 1, delimiter: node.attrs.delimiter } : { marker: node.attrs.marker }),
  });
  state.next(node.content);
  const list = state.top() as unknown as { children?: Md[] };
  for (const item of list.children ?? []) item.spread = loose && spread(item.spread);
  state.closeNode();
}

/** The marker each list was written with, read off the file into
 *  Milkdown's own `marker` and `delimiter` (`listMarkersFromFile`). */
const listMarkers = $remark("dkListMarkers", () => () => (tree: unknown, file: { value?: unknown }) => {
  const text = String(file.value ?? "");
  if (!placedIn(tree as Md, text)) return;
  const walk = (node: Md) => {
    if (node.type === "list") {
      const at = node.position?.start?.offset;
      if (typeof at === "number") {
        if (node.ordered === true) {
          const delimiter = /^\d{1,9}([.)])/.exec(text.slice(at, at + 11))?.[1];
          if (delimiter) node.delimiter = delimiter;
        } else if (BULLETS.has(text.charAt(at))) node.marker = text.charAt(at);
      }
    }
    node.children?.forEach(walk);
  };
  walk(tree as Md);
});

/** A list's marker comes from its file alone. Milkdown would also keep the
 *  one typed to start a list (`* `) and one a paste brings through the page
 *  (`data-marker`); here a list made in the editor, typed or pasted, takes
 *  the note's spelling. */
function listMarkersFromFile(ctx: Ctx): void {
  ctx.update(remarkMarker.options.key, (prev) => ({ ...prev, list: false }));
  const fromPage = (rules: readonly TagParseRule[] | undefined, attr: string) =>
    rules?.map((rule) => ({
      ...rule,
      getAttrs: (dom: HTMLElement) => {
        const attrs = rule.getAttrs ? rule.getAttrs(dom) : null;
        return attrs === false ? false : { ...attrs, [attr]: null };
      },
    }));
  ctx.update(bulletListSchema.key, (prev) => (c) => {
    const base = prev(c);
    return { ...base, parseDOM: fromPage(base.parseDOM as TagParseRule[] | undefined, "marker") };
  });
  ctx.update(orderedListSchema.key, (prev) => (c) => {
    const base = prev(c);
    return { ...base, parseDOM: fromPage(base.parseDOM as TagParseRule[] | undefined, "delimiter") };
  });
}

/* ---------- Tables ---------- */

/** remark's table, aligned. */
const writeAligned = gfmTableToMarkdown().handlers!.table as unknown as Handle;

const delimiterOf = (align: string | null | undefined) =>
  align === "left" ? ":---" : align === "right" ? "---:" : align === "center" ? ":---:" : "---";

/** A table: aligned when the file's was, else each row on its own line as
 *  `| a | b |`, those still as read written so. */
const writeTable: Handle = (node, parent, state, info) => {
  if (node.aligned === true) return writeAligned(node, parent, state, info);
  const rows = node.children ?? [];
  const columns = Math.max(0, ...rows.map((row) => (row.children ?? []).length));
  const align = (Array.isArray(node.align) ? node.align : []) as (string | null)[];
  const exit = state.enter("table");
  const lines: string[] = [];
  let delimiter: string | null = null;
  const cells = (row: Md): string => {
    const exitRow = state.enter("tableRow");
    const said = (row.children ?? []).map((cell) => state.handle(cell, row, state, { ...info, before: " ", after: " " }));
    exitRow();
    while (said.length < columns) said.push("");
    return `| ${said.join(" | ")} |`;
  };
  rows.forEach((row) => {
    const read = row.asRead as { line: string; table: TableRead } | undefined;
    lines.push(read ? read.line : cells(row));
    if (read && delimiter === null && read.table.align.length === columns && sameValue(read.table.align, align.slice(0, columns)))
      delimiter = read.table.delimiter;
  });
  exit();
  if (lines.length > 0) {
    const fresh = `| ${Array.from({ length: columns }, (_, c) => delimiterOf(align[c])).join(" | ")} |`;
    lines.splice(1, 0, delimiter ?? fresh);
  }
  return lines.join("\n");
};

/* ---------- Text ---------- */

const WORD = /[\p{L}\p{N}]/u;
const SPACE = /[ \t]/;
const DIGIT = /[0-9]/;
const ENTITY = /^(?:#[0-9]{1,7};|#[xX][0-9a-fA-F]{1,6};|[A-Za-z][A-Za-z0-9]{1,31};)/;
const ENTITY_SO_FAR = /^(?:#[0-9]{0,7}|#[xX][0-9a-fA-F]{0,6}|[A-Za-z][A-Za-z0-9]{0,31})$/;

/**
 * Text as remark escapes it, less the backslashes that change nothing:
 * before `_` between two letters or digits (`snake_case`: such a `_` can
 * neither open nor close emphasis), before `*` with a space or tab on both
 * sides after words on its line (`2 * 3`: neither can it, and it starts no
 * list), before `&` that starts no character reference (`AT&T`), and
 * before `[` closed by a `]` with no other bracket between them that is
 * no footnote or task's box and is followed by none of `(`, `[`, `:`
 * (`[1]`, `[TODO]`: no definition is ever written, see `markReferences`,
 * so such brackets make no link), and, where `dollars` (`markDollars`),
 * before a `$` with no `$` beside it that has a space or nothing before it,
 * or a digit after it (`$5`, `($3)`, `US$4`: the editor reads `$…$` as a
 * formula only when its closing `$` has neither, so a `$` like these never
 * closes one). `before` and `after` are the characters around the text.
 */
export function needless(value: string, before: string, after: string, dollars: boolean): string {
  if (!value.includes("\\")) return value;
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch !== "\\" || i + 1 >= value.length) {
      out += ch;
      continue;
    }
    const next = value[i + 1];
    const prev = i > 0 ? value[i - 1] : before.slice(-1);
    const following = i + 2 < value.length ? value[i + 2] : after.charAt(0);
    let drop = false;
    if (next === "_") drop = WORD.test(prev) && WORD.test(following);
    else if (next === "*") drop = SPACE.test(prev) && SPACE.test(following) && wordsBefore(value, i);
    else if (next === "&") {
      const rest = value.slice(i + 2);
      drop = !ENTITY.test(rest) && !ENTITY_SO_FAR.test(rest);
    } else if (next === "[") drop = plainBrackets(value, i + 1, after);
    else if (next === "$") {
      const lone = prev !== "$" && following !== "$" && !(following === "\\" && value[i + 3] === "$");
      drop = dollars && lone && (prev === "" || /\s/.test(prev) || DIGIT.test(following));
    }
    out += drop ? next : ch + next;
    i++;
  }
  return out;
}

/** The blocks of words whose every `$` is in their text: no formula, and no
 *  `$` in code, html, a link's address or a comment. A `$` written bare can
 *  only start a formula with another `$` after it, and there a bare one
 *  that never closes a formula (`needless`) makes it text, taking the other
 *  `$` with it; with no `$` but bare ones and escaped ones, nothing is lost.
 *  Their text nodes say so (`DOLLARS`). */
const DOLLARS = "dkDollarsBare";
const WORDS_BLOCKS = new Set(["paragraph", "heading", "tableCell"]);
const OWN_FIELDS = new Set(["type", "children", "position", "data"]);

function markDollars(node: Md): void {
  if (!WORDS_BLOCKS.has(node.type)) {
    node.children?.forEach(markDollars);
    return;
  }
  const texts: Md[] = [];
  let other = false;
  const walk = (parent: Md) => {
    for (const child of parent.children ?? []) {
      if (child.type === "text") texts.push(child);
      else if (child.type === "inlineMath" || saysDollar(child)) other = true;
      walk(child);
    }
  };
  walk(node);
  if (!other) for (const text of texts) text.data = { ...text.data, [DOLLARS]: true };
}

const saysDollar = (node: Md) =>
  Object.entries(node).some(([field, value]) => !OWN_FIELDS.has(field) && JSON.stringify(value ?? "").includes("$"));

/** Whether the `[` at `value[at]` is closed by a `]` with no other bracket
 *  between, escaped or not, and is no footnote (`[^`), no task's box
 *  (`[ ]`, `[x]`) and leads to no link or definition. */
function plainBrackets(value: string, at: number, after: string): boolean {
  if (value[at + 1] === "^" || (value[at + 2] === "]" && /[\s xX]/.test(value[at + 1]))) return false;
  for (let j = at + 1; j < value.length; j++) {
    const ch = value[j];
    if (ch === "\\") {
      if (value[j + 1] === "[" || value[j + 1] === "]") return false;
      j++;
      continue;
    }
    if (ch === "[") return false;
    if (ch === "]") {
      const following = j + 1 < value.length ? value[j + 1] : after.charAt(0);
      return following !== "(" && following !== "[" && following !== ":";
    }
  }
  return false;
}

/** Whether the line holding `value[at]` has something other than spaces
 *  before it, inside `value`. */
function wordsBefore(value: string, at: number): boolean {
  for (let i = at - 1; i >= 0; i--) {
    const ch = value[i];
    if (ch === "\n" || ch === "\r") return false;
    if (!SPACE.test(ch)) return true;
  }
  return false;
}

/* ---------- The editor's parts ---------- */

const AsWrittenReady = createTimer("AsWrittenReady");

/** The parser and serializer above in place of Milkdown's, before the
 *  document is first read. */
const states: MilkdownPlugin = (ctx) => {
  ctx.record(AsWrittenReady);
  ctx.update(editorStateTimerCtx, (timers) => timers.concat(AsWrittenReady));
  return async () => {
    await Promise.all([ctx.wait(ParserReady), ctx.wait(SerializerReady)]);
    const schema = ctx.get(schemaCtx);
    const remark = ctx.get(remarkCtx);
    ctx.set(parserCtx, ReadingState.make(schema, remark));
    ctx.set(serializerCtx, WritingState.make(schema, remark));
    ctx.done(AsWrittenReady);
    return () => {
      ctx.update(editorStateTimerCtx, (timers) => timers.filter((timer) => timer !== AsWrittenReady));
      ctx.clearTimer(AsWrittenReady);
    };
  };
};

/** Everything an editor uses: `editor.use(asWritten).config(configureAsWritten)`. */
export const asWritten: MilkdownPlugin[] = [...listMarkers, states];

/** .config() entry: lists that keep their marker and tightness, and the
 *  writers above. */
export function configureAsWritten(ctx: Ctx): void {
  listMarkersFromFile(ctx);
  ctx.update(bulletListSchema.key, (prev) => (c) => {
    const base = prev(c);
    return { ...base, toMarkdown: { match: base.toMarkdown.match, runner: (state, node) => writeListNode(state, node, false) } };
  });
  ctx.update(orderedListSchema.key, (prev) => (c) => {
    const base = prev(c);
    return { ...base, toMarkdown: { match: base.toMarkdown.match, runner: (state, node) => writeListNode(state, node, true) } };
  });
  ctx.update(remarkStringifyOptionsCtx, (prev) => {
    const text = (prev.handlers as Record<string, Handle> | undefined)?.text ?? (defaultHandlers.text as unknown as Handle);
    return {
      ...prev,
      bullet: "-" as const,
      rule: "-" as const,
      handlers: {
        ...prev.handlers,
        text: ((node: Md, parent: Md | undefined, state: State, info: Info) =>
          needless(text(node, parent, state, info), info.before, info.after, node.data?.[DOLLARS] === true)) as never,
        list: writeList as never,
        table: writeTable as never,
        [KEPT_ITEM]: ((node: Md) => String(node.value)) as never,
      },
    };
  });
}
