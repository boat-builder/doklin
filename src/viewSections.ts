// A note's sections as real containers while its custom view is shown, and
// its part names in every note (docs/views.md, docs/architecture.md
// *Custom views in the editor*).
//
// Markdown is a flat run of blocks. A view styles sections (a heading and
// what follows it), so while one is shown the document is folded: the
// blocks before the first heading sit in a `dk_lead` (`header`), and each
// heading with what follows it, up to the next heading of its level or
// higher, in a `dk_section` (`section.level-N`) holding the heading and a
// `dk_body` (`div.body`). A note whose view is not shown is never folded.
//
// The fold changes no Markdown: the three nodes write their children and
// nothing of their own, so the note is written byte for byte as it is flat.
// Folding and unfolding are wrap and lift steps, never a replacement of the
// document, so positions map through them: the caret, the undo history and
// the comments keep their places. One appendTransaction keeps the fold; it
// looks at a transaction's steps first and does nothing for an edit inside
// one textblock, so typing never walks the document.
//
// `<!-- part: name -->` on the line above a block names it: a `dk_part`
// around the block, in every note, so the name travels with its block when
// the block is moved. Which comment names a block is `partOfComment`, the
// rule the fit check's outline goes by too.

import type { Node as ProseNode, NodeType, ResolvedPos, Schema } from "@milkdown/kit/prose/model";
import { NodeRange, Slice } from "@milkdown/kit/prose/model";
import { EditorState, Plugin, PluginKey, Selection, type Command, type Transaction } from "@milkdown/kit/prose/state";
import { AttrStep, ReplaceAroundStep, ReplaceStep, type Step } from "@milkdown/kit/prose/transform";
import type { NodeViewConstructor } from "@milkdown/kit/prose/view";
import {
  chainCommands,
  createParagraphNear,
  deleteSelection,
  joinForward,
  joinTextblockBackward,
  liftEmptyBlock,
  newlineInCode,
  selectNodeBackward,
  selectNodeForward,
  splitBlock,
} from "@milkdown/kit/prose/commands";
import type { Ctx } from "@milkdown/kit/ctx";
import { trailingConfig } from "@milkdown/kit/plugin/trailing";
import { editorViewCtx } from "@milkdown/kit/core";
import { paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { $nodeSchema, $prose, $remark, $shortcut, $view } from "@milkdown/kit/utils";
import { isDrawingLanguage } from "./drawingSvg";
import { isFlowchart, isMermaidLanguage } from "./flowchart/kind";
import { PART_COMMENT, partOfComment } from "./viewSelector";

export const SECTION = "dk_section";
export const BODY = "dk_body";
export const LEAD = "dk_lead";
export const PART = "dk_part";
/** A part in the Markdown tree: its comment and the block it names. */
export const PART_MD = "dkPart";

/** What the fold makes: never a block of the note's own. */
const FOLDS = new Set([SECTION, BODY, LEAD]);
/** What stands between the note and its own blocks. */
const HOLDERS = new Set([SECTION, BODY, LEAD, PART]);

/* ---------- The note's own blocks, through what holds them ---------- */

/** Every block of the note as the flat note has it, in order, with where
 *  it is: through the lead, sections, bodies and parts. `fn` returning
 *  false stops the walk. */
export function eachNoteBlock(doc: ProseNode, fn: (node: ProseNode, pos: number) => boolean | void): void {
  const walk = (parent: ProseNode, start: number): boolean => {
    let go = true;
    parent.forEach((node, offset) => {
      if (!go) return;
      const pos = start + offset;
      go = HOLDERS.has(node.type.name) ? walk(node, pos + 1) : fn(node, pos) !== false;
    });
    return go;
  };
  walk(doc, 0);
}

/** The depth at which the note's own blocks stand around `$pos`: 1 in a
 *  flat note, deeper inside the lead, a section, a body or a part; 0 at
 *  the document's own level. */
export function noteDepth($pos: ResolvedPos): number {
  let d = 0;
  while (d < $pos.depth && (d === 0 || HOLDERS.has($pos.node(d).type.name))) d++;
  return d;
}

/** What a block of the note is in the structure a view sees (docs/views.md):
 *  its tag and classes; null for what is drawn as nothing (markup). Only a
 *  block's own kind: the fold's containers and lists' items are the
 *  drawing's to say. */
export function blockKindOf(node: ProseNode): { tag: string; classes: string[] } | null {
  switch (node.type.name) {
    case "heading":
      return { tag: `h${node.attrs.level}`, classes: [] };
    case "bullet_list":
      return { tag: "ul", classes: [] };
    case "ordered_list":
      return { tag: "ol", classes: [] };
    case "blockquote":
      return { tag: "blockquote", classes: [] };
    case "callout":
      return { tag: "div", classes: ["callout", `callout-${node.attrs.kind}`] };
    case "code_block": {
      const lang = String(node.attrs.language ?? "");
      const drawn = isDrawingLanguage(lang) || (isMermaidLanguage(lang) && isFlowchart(node.textContent));
      return { tag: drawn ? "figure" : "pre", classes: [] };
    }
    case "table":
      return { tag: "div", classes: ["table"] };
    case "hr":
      return { tag: "hr", classes: [] };
    case "html":
      return null;
    default:
      // Paragraphs, and what Doklin draws in a paragraph's place: a
      // picture, a Drive file.
      return { tag: "p", classes: [] };
  }
}

/* ---------- Part names in the Markdown ---------- */

type MdNode = {
  type: string;
  value?: unknown;
  children?: MdNode[];
  position?: { start?: { line?: number }; end?: { line?: number } };
  [key: string]: unknown;
};

/** The comment a top-level block of the Markdown tree is, or null. By the
 *  time this runs Milkdown has made a top-level html block a paragraph
 *  holding it (remarkHtmlTransformer). */
function commentOf(node: MdNode | undefined): string | null {
  if (!node) return null;
  if (node.type === "html" && typeof node.value === "string") return PART_COMMENT.test(node.value.trim()) ? node.value : null;
  if (node.type === "paragraph" && node.children?.length === 1) return commentOf(node.children[0]);
  return null;
}

/** A part comment and the block under it become one `dkPart`. Of two part
 *  comments in a row the second names the block, as in the outline. */
function liftParts(tree: MdNode): void {
  const kids = tree.children;
  if (!Array.isArray(kids)) return;
  for (let i = 0; i < kids.length - 1; i++) {
    const marker = commentOf(kids[i]);
    const name = marker === null ? null : partOfComment(marker);
    if (marker === null || name === null || commentOf(kids[i + 1]) !== null) continue;
    const next = kids[i + 1];
    const end = kids[i].position?.end?.line;
    const start = next.position?.start?.line;
    kids.splice(i, 2, {
      type: PART_MD,
      name,
      marker: marker.trim(),
      // No blank line between the comment and its block in the file.
      tight: typeof end === "number" && typeof start === "number" && start - end === 1,
      children: [next],
      position: { start: kids[i].position?.start, end: next.position?.end },
    });
  }
}

export const partRemark = $remark(PART_MD, () => {
  // remark's processor and tree, as callout.ts has them.
  return function (this: any) {
    const data = this.data();
    const ext: unknown[] = data.toMarkdownExtensions || (data.toMarkdownExtensions = []);
    ext.push({
      handlers: {
        [PART_MD](node: { marker: string; tight: boolean }, _parent: unknown, state: { containerFlow: (n: unknown, i: unknown) => string }, info: unknown) {
          return node.marker + (node.tight ? "\n" : "\n\n") + state.containerFlow(node, info);
        },
      },
    });
    return (tree: any) => liftParts(tree as MdNode);
  };
});

const PART_ATTRS = {
  name: { default: "", validate: "string" },
  marker: { default: "", validate: "string" },
  tight: { default: true, validate: "boolean" },
};

export const partSchema = $nodeSchema(PART, () => ({
  content: "block",
  group: "block",
  attrs: PART_ATTRS,
  // Never made from pasted HTML: a name comes from the Markdown.
  parseDOM: [],
  toDOM: (node) => ["div", { class: "dk-part", "data-part": node.attrs.name }, 0],
  parseMarkdown: {
    match: (node) => node.type === PART_MD,
    runner: (state, node, type: NodeType) => {
      state.openNode(type, { name: String(node.name), marker: String(node.marker), tight: node.tight === true });
      state.next(node.children);
      state.closeNode();
    },
  },
  // Its comment as the file had it, then its block.
  toMarkdown: {
    match: (node) => node.type.name === PART,
    runner: (state, node) => {
      state.openNode(PART_MD, undefined, { marker: node.attrs.marker, tight: node.attrs.tight });
      state.next(node.content);
      state.closeNode();
    },
  },
}));

// A part holding a heading says so as a heading does (blockClasses.ts), so
// that what follows sits flush under it: kept as the heading comes or goes.
// It says what its block is (`data-dk-tag`, `data-dk-class`), so that a
// view's step to its block can stand on the box (src/viewEditorCss.ts).
export const partView = $view(partSchema.node, (): NodeViewConstructor => (initial) => {
  const dom = document.createElement("div");
  dom.className = "dk-part";
  const paint = (node: ProseNode) => {
    dom.dataset.part = String(node.attrs.name);
    dom.classList.toggle("dk-heading", node.firstChild?.type.name === "heading");
    const kind = node.firstChild ? blockKindOf(node.firstChild) : null;
    dom.dataset.dkTag = kind?.tag ?? "";
    dom.dataset.dkClass = kind?.classes.join(" ") ?? "";
  };
  paint(initial);
  return {
    dom,
    contentDOM: dom,
    update(node) {
      if (node.type !== initial.type) return false;
      paint(node);
      return true;
    },
  };
});

/* ---------- The three containers of the fold ---------- */

const NEVER = { match: () => false, runner: () => {} };

export const sectionSchema = $nodeSchema(SECTION, () => ({
  // The heading, then the body. A part above the heading is the section's
  // while folded: nothing stands between a section and its heading.
  content: "block dk_body",
  group: "block",
  attrs: { level: { default: 2, validate: "number" }, part: { default: "", validate: "string" }, marker: PART_ATTRS.marker, tight: PART_ATTRS.tight },
  parseDOM: [],
  toDOM: (node) => ["section", { class: `level-${node.attrs.level}${node.attrs.part ? ` ${node.attrs.part}` : ""}` }, 0],
  parseMarkdown: NEVER,
  toMarkdown: {
    match: (node) => node.type.name === SECTION,
    runner: (state, node) => {
      if (!node.attrs.part) {
        state.next(node.content);
        return;
      }
      // The part around its heading, as the flat note holds it: written as
      // any block of the note is, so a note kept as written (asWritten.ts)
      // is the same folded or flat.
      const { part, marker, tight } = node.attrs;
      state.next(node.type.schema.nodes[PART].create({ name: part, marker, tight }, node.child(0)));
      state.next(node.child(1));
    },
  },
}));

const container = (name: string, content: string, dom: () => [string, Record<string, string>]) =>
  $nodeSchema(name, () => ({
    content,
    group: "block",
    parseDOM: [],
    toDOM: () => [...dom(), 0],
    parseMarkdown: NEVER,
    toMarkdown: { match: (node) => node.type.name === name, runner: (state, node) => state.next(node.content) },
  }));

export const bodySchema = container(BODY, "block*", () => ["div", { class: "body" }]);
export const leadSchema = container(LEAD, "block+", () => ["header", {}]);

/* ---------- Folding ---------- */

/** A note block's heading level, through the part around it; 0 for none. */
function levelOf(node: ProseNode): number {
  if (node.type.name === "heading") return Number(node.attrs.level) || 0;
  if (node.type.name === PART && node.firstChild) return levelOf(node.firstChild);
  return 0;
}

const holdsFolds = (doc: ProseNode): boolean => {
  let found = false;
  doc.forEach((node) => {
    if (FOLDS.has(node.type.name)) found = true;
  });
  return found;
};

/** Whether the document is folded as it should be: a lead of plain blocks,
 *  then sections only, each holding plain blocks and then deeper sections. */
export function foldedRight(doc: ProseNode): boolean {
  let from = 0;
  if (doc.childCount && doc.child(0).type.name === LEAD) {
    let ok = true;
    doc.child(0).forEach((n) => {
      if (levelOf(n) || FOLDS.has(n.type.name)) ok = false;
    });
    if (!ok) return false;
    from = 1;
  }
  const sectionsRight = (parent: ProseNode, start: number, above: number, top: boolean): boolean => {
    let sawSection = false;
    for (let k = start; k < parent.childCount; k++) {
      const n = parent.child(k);
      if (n.type.name !== SECTION) {
        if (top || sawSection || levelOf(n) || FOLDS.has(n.type.name)) return false;
        continue;
      }
      sawSection = true;
      const head = n.child(0);
      const level = head.type.name === "heading" ? levelOf(head) : 0;
      if (!level || level <= above || n.attrs.level !== level) return false;
      if (!sectionsRight(n.child(1), 0, level, false)) return false;
    }
    return true;
  };
  return sectionsRight(doc, from, 0, true);
}

/** Lift every container of the fold: the steps that make the note flat.
 *  A section's part goes back around its heading. */
export function unfold(tr: Transaction): Transaction {
  const part = tr.doc.type.schema.nodes[PART];
  // Outermost first: lifting a section puts its heading and body at the
  // top, and the body is lifted on a later round.
  for (;;) {
    let at = -1;
    let found: ProseNode | null = null;
    tr.doc.forEach((n, offset) => {
      if (at < 0 && FOLDS.has(n.type.name)) {
        at = offset;
        found = n;
      }
    });
    if (at < 0 || !found) return tr;
    const node: ProseNode = found;
    if (node.type.name === SECTION && node.attrs.part) {
      const head = node.child(0);
      const range = new NodeRange(tr.doc.resolve(at + 1), tr.doc.resolve(at + 1 + head.nodeSize), 1);
      tr.wrap(range, [{ type: part, attrs: { name: node.attrs.part, marker: node.attrs.marker, tight: node.attrs.tight } }]);
      tr.setNodeMarkup(at, undefined, { ...node.attrs, part: "", marker: "", tight: true });
      continue;
    }
    tr.step(new ReplaceAroundStep(at, at + node.nodeSize, at + 1, at + node.nodeSize - 1, Slice.empty, 0, true));
  }
}

/** Wrap a flat note's blocks into the lead and sections. */
export function fold(tr: Transaction, schema: Schema): Transaction {
  const section = schema.nodes[SECTION];
  const body = schema.nodes[BODY];
  const lead = schema.nodes[LEAD];
  // The headings, last first: wrapping what follows a heading leaves the
  // heading where it is, and by the time a heading is reached all that
  // follows it is plain blocks and sections already made.
  const heads: { pos: number; level: number }[] = [];
  tr.doc.forEach((node, offset) => {
    const level = levelOf(node);
    if (level) heads.push({ pos: offset, level });
  });
  for (const { pos: from, level } of heads.reverse()) {
    let head = tr.doc.nodeAt(from)!;
    let named = { part: "", marker: "", tight: true };
    if (head.type.name === PART) {
      // Its name is the section's: the heading comes out of the part.
      named = { part: String(head.attrs.name), marker: String(head.attrs.marker), tight: head.attrs.tight === true };
      tr.step(new ReplaceAroundStep(from, from + head.nodeSize, from + 1, from + head.nodeSize - 1, Slice.empty, 0, true));
      head = tr.doc.nodeAt(from)!;
    }
    const headEnd = from + head.nodeSize;
    // The section runs to the next heading, or section, of its level or higher.
    let to = headEnd;
    for (let k = tr.doc.resolve(from).index(0) + 1; k < tr.doc.childCount; k++) {
      const n = tr.doc.child(k);
      const l = n.type === section ? Number(n.attrs.level) : levelOf(n);
      if (l && l <= level) break;
      to += n.nodeSize;
    }
    if (headEnd < to) tr.wrap(new NodeRange(tr.doc.resolve(headEnd), tr.doc.resolve(to), 0), [{ type: body }]);
    else tr.insert(headEnd, body.create());
    const bodyNode = tr.doc.nodeAt(headEnd)!;
    tr.wrap(new NodeRange(tr.doc.resolve(from), tr.doc.resolve(headEnd + bodyNode.nodeSize), 0), [{ type: section, attrs: { level, ...named } }]);
  }
  // Everything before the first heading.
  const first = tr.doc.firstChild;
  if (first && first.type !== section) {
    let end = 0;
    tr.doc.forEach((n, offset) => {
      if (n.type !== section && end === offset) end = offset + n.nodeSize;
    });
    tr.wrap(new NodeRange(tr.doc.resolve(0), tr.doc.resolve(end), 0), [{ type: lead }]);
  }
  return tr;
}

/* ---------- Keeping it folded ---------- */

type FoldState = { on: boolean };
export const foldKey = new PluginKey<FoldState>("dk-fold");

/** Whether a step is an edit inside one textblock: typing, a mark. */
function insideTextblock(step: Step, doc: ProseNode): boolean {
  if (step instanceof ReplaceStep) {
    const { from, to, slice } = step as unknown as { from: number; to: number; slice: Slice };
    let blocks = false;
    slice.content.forEach((n) => {
      if (n.isBlock) blocks = true;
    });
    if (blocks || slice.openStart || slice.openEnd) return false;
    const $from = doc.resolve(from);
    return $from.parent.isTextblock && $from.sameParent(doc.resolve(to));
  }
  if (step instanceof AttrStep) {
    const node = doc.nodeAt((step as unknown as { pos: number }).pos);
    return !!node && !levelOf(node) && node.type.name !== PART;
  }
  if (step instanceof ReplaceAroundStep) return false;
  // Marks, and the document's own attributes.
  return true;
}

function structural(trs: readonly Transaction[]): boolean {
  for (const tr of trs) for (let i = 0; i < tr.steps.length; i++) if (!insideTextblock(tr.steps[i], tr.docs[i])) return true;
  return false;
}

/** Whether the note is folded now. */
export const isFolded = (state: EditorState): boolean => foldKey.getState(state)?.on === true;

/** Fold or unfold the note, as a transaction of its own outside the undo
 *  history: showing the view or the plain note is not an edit. */
export function setFolded(view: { state: EditorState; dispatch: (tr: Transaction) => void }, on: boolean): void {
  const { state } = view;
  if (isFolded(state) === on) return;
  const tr = unfold(state.tr);
  if (on) fold(tr, state.schema);
  view.dispatch(tr.setMeta(foldKey, { on }).setMeta("addToHistory", false));
}

export const foldPlugin = $prose(
  () =>
    new Plugin<FoldState>({
      key: foldKey,
      state: {
        init: () => ({ on: false }),
        apply: (tr, st) => (tr.getMeta(foldKey) as FoldState | undefined) ?? st,
      },
      props: {
        attributes: (state): Record<string, string> => (isFolded(state) ? { class: "dk-viewed" } : {}),
      },
      appendTransaction(trs, _old, state) {
        if (!trs.some((tr) => tr.docChanged) || trs.some((tr) => tr.getMeta(foldKey))) return null;
        if (!structural(trs)) return null;
        const on = isFolded(state);
        if (on ? foldedRight(state.doc) : !holdsFolds(state.doc)) return null;
        // Refolded whole: an edit that adds, removes or retypes a block is
        // rare next to typing, and a note has few headings. A plain note
        // that was pasted a section is made flat again.
        const tr = unfold(state.tr);
        if (on) fold(tr, state.schema);
        return tr;
      },
    }),
);

/* ---------- Keys at a section's edge ---------- */

// Where a key would act across a section's edge, it does what it does in
// the plain note: the command the plain note runs there is run on the note
// unfolded, and what it changed is applied to the folded note as one step
// over just the part that differs (unfold and refold steps of their own
// would break undo's grouping). The edges, and the plain note's command at
// each (Milkdown's base keymap: no block-specific handler acts there):
//
//   Enter in a section's heading                        splitting the heading
//   Backspace at the start of a body's first block      joining it to the heading
//   Delete at the end of a textblock that ends a body,  joining what follows
//     or a heading (through lists and quotes; never
//     out of an isolating node such as a table cell)
//   Backspace or Delete over a selection from one       deleting it
//     section into another
//
// Anywhere else a key acts inside one container, as it does in the plain
// note, and is left to the editor's own handlers.
function flatly(command: Command): Command {
  return (state, dispatch) => {
    const flat = unfold(state.tr);
    const flatState = EditorState.create({ schema: state.schema, doc: flat.doc, selection: state.selection.map(flat.doc, flat.mapping) });
    let done: Transaction | null = null;
    // Asked of the state alone: at these edges the caret is at a block's
    // start or end, which needs no layout to tell.
    if (!command(flatState, (t) => (done = t))) return false;
    if (!dispatch) return true;
    const result = done as Transaction | null;
    const whole = state.tr;
    for (const step of flat.steps) whole.step(step);
    if (result) for (const step of result.steps) whole.step(step);
    fold(whole, state.schema);
    const sel = (result ? result.selection : flatState.selection).map(whole.doc, whole.mapping.slice(flat.steps.length + (result?.steps.length ?? 0)));
    const tr = state.tr;
    const step = difference(state.doc, whole.doc);
    if (step === undefined) for (const s of whole.steps) tr.step(s);
    else if (step) tr.step(step);
    // The two documents are equal, so the selection's places hold in both.
    tr.setSelection(Selection.fromJSON(tr.doc, sel.toJSON()));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** One step from `a` to `b` over the range where they differ: null when
 *  they are the same, undefined when no single step makes `b` exactly. */
function difference(a: ProseNode, b: ProseNode): Step | null | undefined {
  const start = a.content.findDiffStart(b.content);
  if (start == null) return null;
  const end = a.content.findDiffEnd(b.content);
  if (!end) return undefined;
  let { a: endA, b: endB } = end;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  try {
    const step = new ReplaceStep(start, endA, b.slice(start, endB));
    const applied = step.apply(a);
    return applied.doc && applied.doc.eq(b) ? step : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the caret is in a section's heading. */
function inSectionHeading(state: EditorState): boolean {
  const { $from } = state.selection;
  return $from.depth >= 2 && $from.parent.isTextblock && $from.node($from.depth - 1).type.name === SECTION && $from.index($from.depth - 1) === 0;
}

/** The nearest container of the fold around `$pos`, by where it starts. */
function foldAround($pos: ResolvedPos): number {
  for (let d = $pos.depth; d > 0; d--) if (FOLDS.has($pos.node(d).type.name)) return $pos.before(d);
  return -1;
}

const crossingSelection = (state: EditorState): boolean => !state.selection.empty && foldAround(state.selection.$from) !== foldAround(state.selection.$to);

/** Backspace at the start of a body's first block, named or not. */
function atBodyStart(state: EditorState): boolean {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parentOffset !== 0) return false;
  let d = $from.depth - 1;
  if ($from.node(d).type.name === PART) d--;
  return d > 0 && $from.node(d).type.name === BODY && $from.index(d) === 0;
}

/** Delete at the end of a textblock with a section's edge after it: out
 *  through every container it is the last of, to the block beside them. An
 *  empty textblock is left to its own handlers (a list item's, a
 *  heading's), which act at a block's start. */
function atEdgeAfter(state: EditorState): boolean {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.content.size === 0 || $from.parentOffset !== $from.parent.content.size) return false;
  let crossed = false;
  for (let k = $from.depth - 1; k >= 0; k--) {
    const parent = $from.node(k);
    const index = $from.index(k);
    if (k > 0 && parent.type.spec.isolating) return false;
    if (index < parent.childCount - 1) return crossed || FOLDS.has(parent.child(index + 1).type.name);
    if (FOLDS.has(parent.type.name)) crossed = true;
  }
  return false;
}

// What the plain note runs for each key (Milkdown's base keymap, its
// Backspace as Milkdown overrides it).
const ENTER = chainCommands(newlineInCode, createParagraphNear, liftEmptyBlock, splitBlock);
const BACKSPACE = chainCommands(deleteSelection, joinTextblockBackward, selectNodeBackward);
const DELETE = chainCommands(deleteSelection, joinForward, selectNodeForward);

// Ahead of every other handler of the key: at these edges the plain note's
// own handlers are the base keymap's, run here on the flat note.
const EDGE_PRIORITY = 1000;

const when =
  (edge: (state: EditorState) => boolean, command: Command): Command =>
  (state, dispatch) =>
    isFolded(state) && edge(state) && flatly(command)(state, dispatch);

export const edgeKeys = $shortcut(() => ({
  Enter: { key: "Enter", priority: EDGE_PRIORITY, onRun: () => when(inSectionHeading, ENTER) },
  Backspace: { key: "Backspace", priority: EDGE_PRIORITY, onRun: () => when((s) => crossingSelection(s) || atBodyStart(s), BACKSPACE) },
  Delete: { key: "Delete", priority: EDGE_PRIORITY, onRun: () => when((s) => crossingSelection(s) || atEdgeAfter(s), DELETE) },
}));

/* ---------- The paragraph a note ends with ---------- */

/** The note's last block, as the flat note has it. */
export function lastNoteBlock(node: ProseNode | null): ProseNode | null {
  let n = node;
  for (;;) {
    if (!n) return null;
    if (n.type.name === SECTION) n = n.child(1).lastChild ?? n.child(0);
    else if (n.type.name === LEAD || n.type.name === PART) n = n.lastChild;
    else return n;
  }
}

/** `.config()` entry: what Crepe asks of the note's last block, asked of
 *  the last block of the flat note. A note ends with a paragraph when that
 *  block is not a heading or a paragraph; left to Crepe it would ask the
 *  last section, and add a paragraph to every folded note. Milkdown writes
 *  an empty paragraph as `<br />` unless it is the document's last child,
 *  so that is asked of the flat note too. The paragraph's own factory is
 *  changed in place: a second paragraph schema would come after the
 *  heading's, and the heading would become the block Enter makes. */
export function configureSections(ctx: Ctx): void {
  ctx.update(trailingConfig.key, (prev) => ({
    ...prev,
    shouldAppend: (last) => {
      const block = lastNoteBlock(last);
      return !!block && !["heading", "paragraph"].includes(block.type.name);
    },
  }));
  ctx.update(paragraphSchema.key, (prev) => (c) => {
    const base = prev(c);
    return {
      ...base,
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          const doc = c.get(editorViewCtx).state?.doc;
          if (node.content.size === 0 && doc && doc.lastChild !== node && lastNoteBlock(doc.lastChild) === node) {
            state.openNode("paragraph");
            state.closeNode();
            return;
          }
          base.toMarkdown.runner(state, node);
        },
      },
    };
  });
}

/** Everything an editor uses: `editor.use(viewSections).config(configureSections)`. */
export const viewSections = [...partRemark, ...partSchema, partView, ...sectionSchema, ...bodySchema, ...leadSchema, foldPlugin, edgeKeys].flat();
