// SPIKE (custom views, never merged): a note's sections as real containers
// while a custom view is drawn.
//
// Markdown is a flat run of blocks. A view styles sections (a heading and
// what follows it), so while one is drawn the document is folded: the
// blocks before the first heading sit in a `dk_lead` (`header`), and each
// heading with what follows it, up to the next heading of its level or
// higher, in a `dk_section` (`section.level-N`) holding the heading and a
// `dk_body` (`.body`). A note with no view is never folded.
//
// The fold changes no markdown: the three nodes write their children and
// nothing else, so the note serializes byte for byte as it does flat.
//
// Folding and unfolding are made of wrap and lift steps, never a
// replacement of the document, so positions map through them: the caret,
// the undo history and the comments keep their places.
//
// The fold is kept by one appendTransaction. It looks at a transaction's
// steps first and does nothing for an edit inside one textblock (typing),
// so typing never walks the document.
//
// `<!-- part: name -->` on the line above a top-level block names it: a
// `dk_part` around the block, in folded and flat notes alike, so the name
// travels with its block.

import type { Node as ProseNode, NodeType, Schema } from "@milkdown/kit/prose/model";
import { NodeRange, Slice } from "@milkdown/kit/prose/model";
import {
  EditorState,
  Plugin,
  Selection,
  PluginKey,
  type Command,
  type Transaction,
} from "@milkdown/kit/prose/state";
import {
  AttrStep,
  ReplaceAroundStep,
  ReplaceStep,
  type Step,
} from "@milkdown/kit/prose/transform";
import {
  chainCommands,
  createParagraphNear,
  joinTextblockBackward,
  joinTextblockForward,
  liftEmptyBlock,
  newlineInCode,
  splitBlock,
} from "@milkdown/kit/prose/commands";
import type { Ctx } from "@milkdown/kit/ctx";
import { trailingConfig } from "@milkdown/kit/plugin/trailing";
import { editorViewCtx } from "@milkdown/kit/core";
import { paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { $nodeSchema, $prose, $remark, $shortcut } from "@milkdown/kit/utils";

export const SECTION = "dk_section";
export const BODY = "dk_body";
export const LEAD = "dk_lead";
export const PART = "dk_part";

const WRAPPERS = new Set([SECTION, BODY, LEAD]);

/* ---------- Part names in the markdown ---------- */

const PART_LINE = /^<!--\s*part:\s*([A-Za-z][\w-]*)\s*-->$/;

/** The name a part marker gives, or null. */
export const partName = (html: string): string | null => PART_LINE.exec(html.trim())?.[1] ?? null;

// Milkdown has made a top-level html block a paragraph holding it
// (remarkHtmlTransformer) by the time this runs.
function markerOf(node: any): string | null {
  if (node?.type === "html" && typeof node.value === "string") return partName(node.value);
  if (node?.type === "paragraph" && node.children?.length === 1) return markerOf(node.children[0]);
  return null;
}

function liftParts(tree: any): void {
  const kids: any[] | undefined = tree?.children;
  if (!Array.isArray(kids)) return;
  for (let i = 0; i < kids.length - 1; i++) {
    const name = markerOf(kids[i]);
    if (!name || markerOf(kids[i + 1])) continue;
    const next = kids[i + 1];
    const end = kids[i].position?.end?.line;
    const start = next.position?.start?.line;
    kids.splice(i, 2, {
      type: "dkPart",
      name,
      // No blank line between the marker and its block in the source.
      tight: typeof end === "number" && typeof start === "number" && start - end === 1,
      children: [next],
      position: { start: kids[i].position?.start, end: next.position?.end },
    });
  }
}

export const partRemark = $remark("dkPart", () => {
  return function (this: any) {
    const data = this.data();
    const ext = data.toMarkdownExtensions || (data.toMarkdownExtensions = []);
    ext.push({
      handlers: {
        dkPart(node: any, _parent: any, state: any, info: any) {
          const inner: string = state.containerFlow(node, info);
          return `<!-- part: ${node.name} -->` + (node.tight ? "\n" : "\n\n") + inner;
        },
      },
    });
    return (tree: any) => liftParts(tree);
  };
});

export const partSchema = $nodeSchema(PART, () => ({
  content: "block",
  group: "block",
  attrs: {
    name: { default: "", validate: "string" },
    tight: { default: true, validate: "boolean" },
  },
  // Never made from a page's html: a name comes from the markdown.
  parseDOM: [],
  toDOM: (node) => ["div", { class: "dk-part", "data-part": node.attrs.name }, 0],
  parseMarkdown: {
    match: (node: { type: string }) => node.type === "dkPart",
    runner: (state: any, node: any, type: NodeType) => {
      state.openNode(type, { name: String(node.name), tight: node.tight === true });
      state.next(node.children);
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === PART,
    runner: (state: any, node: ProseNode) => {
      state.openNode("dkPart", undefined, { name: node.attrs.name, tight: node.attrs.tight });
      state.next(node.content);
      state.closeNode();
    },
  },
}));

/* ---------- The three containers ---------- */

// Each writes its children into its parent and nothing of its own.
const flatToMarkdown = (name: string) => ({
  match: (node: ProseNode) => node.type.name === name,
  runner: (state: any, node: ProseNode) => {
    state.next(node.content);
  },
});
const NEVER = { match: () => false, runner: () => {} };

export const sectionSchema = $nodeSchema(SECTION, () => ({
  // The heading, then the body. A part name above the heading is the
  // section's while it is folded: no element stands between a section and
  // its heading.
  content: "block dk_body",
  group: "block",
  attrs: {
    level: { default: 2, validate: "number" },
    part: { default: "", validate: "string" },
    tight: { default: true, validate: "boolean" },
  },
  parseDOM: [],
  toDOM: (node) => ["section", { class: `level-${node.attrs.level}${node.attrs.part ? ` ${node.attrs.part}` : ""}` }, 0],
  parseMarkdown: NEVER,
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === SECTION,
    runner: (state: any, node: ProseNode) => {
      if (node.attrs.part) {
        state.openNode("dkPart", undefined, { name: node.attrs.part, tight: node.attrs.tight });
        state.next(node.child(0));
        state.closeNode();
        state.next(node.child(1));
      } else state.next(node.content);
    },
  },
}));

export const bodySchema = $nodeSchema(BODY, () => ({
  content: "block*",
  group: "block",
  parseDOM: [],
  toDOM: () => ["div", { class: "body" }, 0],
  parseMarkdown: NEVER,
  toMarkdown: flatToMarkdown(BODY),
}));

export const leadSchema = $nodeSchema(LEAD, () => ({
  content: "block+",
  group: "block",
  parseDOM: [],
  toDOM: () => ["header", {}, 0],
  parseMarkdown: NEVER,
  toMarkdown: flatToMarkdown(LEAD),
}));

/* ---------- The fold ---------- */

/** A top-level block's heading level, through the part around it; 0 for none. */
export function levelOf(node: ProseNode): number {
  if (node.type.name === "heading") return Number(node.attrs.level) || 0;
  if (node.type.name === PART && node.firstChild) return levelOf(node.firstChild);
  return 0;
}

/** Whether the document holds any of the three containers. */
function holdsWrappers(doc: ProseNode): boolean {
  let found = false;
  doc.forEach((node) => {
    if (WRAPPERS.has(node.type.name)) found = true;
  });
  return found;
}

/** Whether the document is folded as it should be: the check after a structural edit. */
export function foldedRight(doc: ProseNode): boolean {
  let i = 0;
  if (doc.childCount && doc.child(0).type.name === LEAD) {
    let ok = true;
    doc.child(0).forEach((n) => {
      if (levelOf(n) || WRAPPERS.has(n.type.name)) ok = false;
    });
    if (!ok) return false;
    i = 1;
  }
  // Sections of any level, each holding only deeper ones.
  const sectionsRight = (parent: ProseNode, from: number, above: number): boolean => {
    let sawSection = false;
    for (let k = from; k < parent.childCount; k++) {
      const n = parent.child(k);
      if (n.type.name !== SECTION) {
        // Plain blocks only before the first section of a body.
        if (sawSection || levelOf(n) || WRAPPERS.has(n.type.name)) return false;
        continue;
      }
      sawSection = true;
      const head = n.child(0);
      const level = head.type.name === "heading" ? levelOf(head) : 0;
      if (!level || level <= above || n.attrs.level !== level) return false;
      if (!sectionsRight(n.child(1), 0, level)) return false;
    }
    return true;
  };
  if (!sectionsRight(doc, i, 0)) return false;
  // The top level holds nothing but the lead and sections.
  for (let k = i; k < doc.childCount; k++) if (doc.child(k).type.name !== SECTION) return false;
  return true;
}

/** Lift every container in the document: the steps that make it flat. */
export function unfold(tr: Transaction): Transaction {
  const part = tr.doc.type.schema.nodes[PART];
  // Outermost first: lifting a section puts its heading and body at the
  // top, and the body is lifted on the next round.
  for (;;) {
    let at = -1;
    let node: ProseNode | null = null;
    tr.doc.forEach((n, offset) => {
      if (at < 0 && WRAPPERS.has(n.type.name)) {
        at = offset;
        node = n;
      }
    });
    if (at < 0 || !node) return tr;
    const found = node as ProseNode;
    if (found.type.name === SECTION && found.attrs.part) {
      // The name goes back around its heading, as the flat note has it.
      const head = found.child(0);
      const range = new NodeRange(tr.doc.resolve(at + 1), tr.doc.resolve(at + 1 + head.nodeSize), 1);
      tr.wrap(range, [{ type: part, attrs: { name: found.attrs.part, tight: found.attrs.tight } }]);
      tr.setNodeMarkup(at, undefined, { ...found.attrs, part: "", tight: true });
      continue;
    }
    const size = found.nodeSize;
    tr.step(new ReplaceAroundStep(at, at + size, at + 1, at + size - 1, Slice.empty, 0, true));
  }
}

/** Wrap a flat document's top-level blocks into the lead and sections. */
export function fold(tr: Transaction, schema: Schema): Transaction {
  const section = schema.nodes[SECTION];
  const body = schema.nodes[BODY];
  const lead = schema.nodes[LEAD];
  // The headings, last first: wrapping what comes after a heading leaves
  // the heading where it is, and by the time a heading is reached all that
  // follows it is plain blocks and sections already made.
  const heads: { pos: number; level: number }[] = [];
  tr.doc.forEach((node, offset) => {
    const level = levelOf(node);
    if (level) heads.push({ pos: offset, level });
  });
  for (const { pos: from, level } of heads.reverse()) {
    let head = tr.doc.nodeAt(from)!;
    let named: { part: string; tight: boolean } = { part: "", tight: true };
    if (head.type.name === PART) {
      // Its name is the section's: the heading comes out of the part.
      named = { part: String(head.attrs.name), tight: head.attrs.tight === true };
      tr.step(new ReplaceAroundStep(from, from + head.nodeSize, from + 1, from + head.nodeSize - 1, Slice.empty, 0, true));
      head = tr.doc.nodeAt(from)!;
    }
    const headEnd = from + head.nodeSize;
    // Its section runs to the next heading, or section, of its level or higher.
    let to = headEnd;
    const index = tr.doc.resolve(from).index(0);
    for (let k = index + 1; k < tr.doc.childCount; k++) {
      const n = tr.doc.child(k);
      const l = n.type === section ? Number(n.attrs.level) : levelOf(n);
      if (l && l <= level) break;
      to += n.nodeSize;
    }
    if (headEnd < to) {
      const range = new NodeRange(tr.doc.resolve(headEnd), tr.doc.resolve(to), 0);
      tr.wrap(range, [{ type: body }]);
    } else {
      tr.insert(headEnd, body.create());
    }
    const bodyNode = tr.doc.nodeAt(headEnd)!;
    const range = new NodeRange(tr.doc.resolve(from), tr.doc.resolve(headEnd + bodyNode.nodeSize), 0);
    tr.wrap(range, [{ type: section, attrs: { level, ...named } }]);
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
export const foldKey = new PluginKey<FoldState>("dk-view-fold");

/** Whether a step is an edit inside one textblock: typing, a mark. */
function insideTextblock(step: Step, doc: ProseNode): boolean {
  if (step instanceof ReplaceStep) {
    const { from, to } = step as unknown as { from: number; to: number };
    const slice = (step as unknown as { slice: Slice }).slice;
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
  for (const tr of trs) {
    for (let i = 0; i < tr.steps.length; i++) if (!insideTextblock(tr.steps[i], tr.docs[i])) return true;
  }
  return false;
}

/** Fold or unfold the whole note, as its own transaction outside the undo history. */
export function setFolded(view: { state: EditorState; dispatch: (tr: Transaction) => void }, on: boolean): void {
  const { state } = view;
  if (foldKey.getState(state)?.on === on) return;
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
      appendTransaction(trs, _old, state) {
        if (!trs.some((tr) => tr.docChanged) || trs.some((tr) => tr.getMeta(foldKey))) return null;
        if (!structural(trs)) return null;
        const on = foldKey.getState(state)?.on;
        if (on ? foldedRight(state.doc) : !holdsWrappers(state.doc)) return null;
        // Refolded whole: an edit that added, removed or retyped a block
        // is rare next to typing, and a note has few headings. A plain note
        // that was pasted a section is made flat again.
        const tr = unfold(state.tr);
        if (on) fold(tr, state.schema);
        return tr;
      },
    }),
);

/* ---------- Keys at a section's edge ---------- */

// Enter, Backspace and Delete where a section's edge lies between the caret
// and the block it would act on (the heading and its body's first block, a
// section and the one before it) do what they do in the flat note: the
// note is unfolded, the base command runs, and the fold is made again.
function flatly(command: Command): Command {
  return (state, dispatch) => {
    if (!foldKey.getState(state)?.on) return false;
    const { $from } = state.selection;
    // Only where a container is between the caret and the top.
    let inContainer = false;
    for (let d = $from.depth; d > 0; d--) if (WRAPPERS.has($from.node(d).type.name)) inContainer = true;
    if (!inContainer) return false;
    const flat = unfold(state.tr);
    const flatState = EditorState.create({
      schema: state.schema,
      doc: flat.doc,
      selection: state.selection.map(flat.doc, flat.mapping),
    });
    let done: Transaction | null = null;
    if (!command(flatState, (t) => (done = t))) return false;
    if (!dispatch) return true;
    const result = done as Transaction | null;
    const whole = state.tr;
    for (const step of flat.steps) whole.step(step);
    if (result) for (const step of result.steps) whole.step(step);
    fold(whole, state.schema);
    const sel = (result ? result.selection : flatState.selection).map(whole.doc, whole.mapping.slice(flat.steps.length + (result?.steps.length ?? 0)));
    // What the key changed, as one step over just the part of the folded
    // note that differs: history then groups it with the typing around it,
    // and everything outside it keeps its place.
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

/** Whether the caret stands where a section's edge would get in the way of the key. */
function atEdge(state: EditorState, key: "Enter" | "Backspace" | "Delete"): boolean {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return false;
  const d = $from.depth - 1;
  const parent = $from.node(d);
  const holder = parent.type.name === PART ? $from.node(d - 1) : parent;
  const index = parent.type.name === PART ? $from.index(d - 1) : $from.index(d);
  const isHead = holder.type.name === SECTION && index === 0;
  if (key === "Enter") return isHead;
  if (key === "Backspace") {
    if ($from.parentOffset !== 0) return false;
    // The first block of a body. A section's heading takes Backspace
    // itself (it becomes a lower one), as in the flat note.
    return holder.type.name === BODY && index === 0;
  }
  if ($from.parentOffset !== $from.parent.content.size) return false;
  // A heading, or the last block of a body or the lead.
  return isHead || ((holder.type.name === BODY || holder.type.name === LEAD) && index === holder.childCount - 1);
}

// Ahead of the base keymap (50), behind what a block of its own does with
// the key (a heading's Backspace makes it a lower one, a callout's lifts).
const EDGE_PRIORITY = 55;
const ENTER = chainCommands(newlineInCode, createParagraphNear, liftEmptyBlock, splitBlock);

export const edgeKeys = $shortcut(() => ({
  Enter: {
    key: "Enter",
    priority: EDGE_PRIORITY,
    onRun: () => (state, dispatch) => atEdge(state, "Enter") && flatly(ENTER)(state, dispatch),
  },
  Backspace: {
    key: "Backspace",
    priority: EDGE_PRIORITY,
    onRun: () => (state, dispatch) => atEdge(state, "Backspace") && flatly(joinTextblockBackward)(state, dispatch),
  },
  Delete: {
    key: "Delete",
    priority: EDGE_PRIORITY,
    onRun: () => (state, dispatch) => atEdge(state, "Delete") && flatly(joinTextblockForward)(state, dispatch),
  },
}));

/* ---------- Everything an editor uses ---------- */

export const viewSectionPlugins = [
  ...partRemark,
  ...partSchema,
  ...sectionSchema,
  ...bodySchema,
  ...leadSchema,
  foldPlugin,
  edgeKeys,
].flat();


/* ---------- The paragraph a note ends with ---------- */

/** The note's last block as the flat note has it. */
export function lastFlatBlock(node: ProseNode | null): ProseNode | null {
  let n = node;
  for (;;) {
    if (!n) return null;
    if (n.type.name === SECTION) n = n.child(1).lastChild ?? n.child(0);
    else if (n.type.name === LEAD || n.type.name === PART) n = n.lastChild;
    else return n;
  }
}

/** `.config()` entry: a note ends with a paragraph when its last block, as
 *  the flat note has it, is not a heading or a paragraph. Left to Crepe it
 *  would ask the last section, and add a paragraph to every folded note. */
export function configureTrailing(ctx: Ctx): void {
  ctx.update(trailingConfig.key, (prev) => ({
    ...prev,
    shouldAppend: (last) => {
      const block = lastFlatBlock(last);
      return !!block && !["heading", "paragraph"].includes(block.type.name);
    },
  }));
  // Milkdown writes an empty paragraph as `<br />` unless it is the
  // document's last child; in a folded note that is a section, so "last"
  // is asked of the flat note here too. The paragraph's own factory is
  // changed in place: a second paragraph schema would come after the
  // heading's, and the heading would become the block Enter makes.
  ctx.update(paragraphSchema.key, (prev) => (c) => {
    const base = prev(c);
    return {
      ...base,
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          const doc = c.get(editorViewCtx).state?.doc;
          if (node.content.size === 0 && doc && doc.lastChild !== node && lastFlatBlock(doc.lastChild) === node) {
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
