// A note's custom view drawn in its editor (docs/views.md, *Drawing a view*;
// docs/architecture.md, *Custom views in the editor*).
//
// The view is put on the note's own nodes, never in a second page: its
// stylesheet, scoped to this editor and written for its DOM
// (src/viewEditorCss.ts), and attributes on the nodes its rules pick (tabs,
// toggles, values), on named blocks (their part's class), on figures and on
// tasks; its islands are frames beside their blocks (src/viewIslands.ts).
// The note's sections are the fold's (src/viewSections.ts): a view is
// drawn only while the note is folded.
//
// What a rule picks is found by the view's own matcher (`selectAll`) in the
// structure read off the document, the one the fit check and the worker's
// pages read off the Markdown. It is read again only when an edit adds,
// removes or changes a block; typing maps what was found and walks nothing.
// Typing in a cell or an item whose values are drawn sets that cell's
// value and its column's span, and nothing else: a cell takes its column's
// `--max`, `--min` and `--sum` from its table (`--dk-max-<column>`…), so a
// new largest number is one attribute, not one for each row. Typing in a
// code block, which may become a figure or stop being one, draws again.

import type { Node as ProseNode, Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep, type Step } from "@milkdown/kit/prose/transform";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { getThread } from "./criticMark";
import { criticActiveKey } from "./criticPlugin";
import { getSearchState, searchKey } from "./searchPlugin";
import { FIGURE_CLASS, editorSelector } from "./viewEditorCss";
import { viewCss, type View } from "./viewFile";
import { islandStands } from "./viewFit";
import { ISLAND_SOURCE, dropIslands, followIslands, islandWidget, type IslandRule } from "./viewIslands";
import { BODY, LEAD, PART, SECTION, blockKindOf, isFolded, setFolded } from "./viewSections";
import { selectAll, type ViewNode } from "./viewSelector";
import { valueSpan, viewValue, type ViewValue } from "./viewValues";

type Found = { key: string; pos: number };
type Matches = {
  tabs: (Found & { kids: number[] })[];
  toggles: (Found & { closed: boolean })[];
  values: Found[];
  islands: (Found & { rule: IslandRule })[];
};
const NONE: Matches = { tabs: [], toggles: [], values: [], islands: [] };

type DrawState = {
  /** The view drawn, or null: none, or the note shown plain. */
  view: View | null;
  matches: Matches;
  /** The tab shown in each tabs holder, by its key; the first if none. */
  tabs: Record<string, number>;
  /** Each toggled section, open or closed, by its key; as `start` if none. */
  toggles: Record<string, boolean>;
  /** The blocks islands stand in for that are shown, by the island's key:
   *  one the caret, a find hit or a comment landed in. */
  sources: Record<string, boolean>;
  decos: DecorationSet;
};

export const drawKey = new PluginKey<DrawState>("dk-view-draw");

/* ---------- The structure, read off the document ---------- */

type Placed = ViewNode & { pos?: number };

/** The note's structure (docs/views.md) with where each node is: what
 *  `noteOutline` reads off the Markdown, read off the folded document. */
export function outlineOf(doc: ProseNode): ViewNode {
  const make = (tag: string, classes: string[], parent: ViewNode | null, pos?: number): Placed => {
    const n: Placed = { tag, classes, attrs: {}, children: [], parent, text: "", pos };
    parent?.children.push(n);
    return n;
  };
  const kids = (node: ProseNode, pos: number, fn: (child: ProseNode, at: number) => void) =>
    node.forEach((child, offset) => fn(child, pos + 1 + offset));
  const root = make("div", ["note"], null);
  make("div", ["title"], root);
  make("div", ["tags"], root);
  const block = (node: ProseNode, pos: number, parent: ViewNode, part: string | null) => {
    const name = node.type.name;
    if (name === PART) {
      const child = node.firstChild;
      if (child) block(child, pos + 1, parent, String(node.attrs.name));
      return;
    }
    if (name === LEAD) {
      const header = make("header", [], parent, pos);
      kids(node, pos, (child, at) => block(child, at, header, null));
      return;
    }
    if (name === SECTION) {
      const classes = [`level-${node.attrs.level}`, ...(node.attrs.part ? [String(node.attrs.part)] : [])];
      const section = make("section", classes, parent, pos);
      const head = node.child(0);
      make(`h${head.attrs.level}`, [], section, pos + 1);
      const bodyAt = pos + 1 + head.nodeSize;
      const body = make("div", ["body"], section, bodyAt);
      kids(node.child(1), bodyAt, (child, at) => block(child, at, body, null));
      return;
    }
    // A heading in a quote or an item: the structure draws none there.
    if (name === "heading" || name === BODY) return;
    const kind = blockKindOf(node);
    if (!kind) return;
    const made = make(kind.tag, part ? [...kind.classes, part] : kind.classes, parent, pos);
    if (name === "bullet_list" || name === "ordered_list") {
      kids(node, pos, (item, at) => {
        const task = item.attrs.checked !== null && item.attrs.checked !== undefined;
        const li = make("li", task ? ["task"] : [], made, at);
        if (task) li.attrs["data-checked"] = item.attrs.checked ? "true" : "false";
        kids(item, at, (child, p) => block(child, p, li, null));
      });
    } else if (name === "blockquote") kids(node, pos, (child, at) => block(child, at, made, null));
    else if (name === "callout") {
      const body = make("div", ["callout-body"], made, pos);
      kids(node, pos, (child, at) => block(child, at, body, null));
    } else if (name === "table") {
      const table = make("table", [], made, pos);
      kids(node, pos, (row, at) => {
        const tr = make("tr", [], table, at);
        kids(row, at, (_cell, p) => make(row.type.name === "table_header_row" ? "th" : "td", [], tr, p));
      });
    }
  };
  doc.forEach((child, offset) => block(child, offset, root, null));
  return root;
}

function matchesOf(doc: ProseNode, view: View): Matches {
  const rules = view.rules.filter((r) => r.kind !== "expect");
  if (!rules.length) return NONE;
  const root = outlineOf(doc);
  const m: Matches = { tabs: [], toggles: [], values: [], islands: [] };
  view.rules.forEach((rule, r) => {
    if (rule.kind === "expect") return;
    selectAll(root, rule.selectors).forEach((picked, k) => {
      const pos = (picked as Placed).pos;
      const node = pos === undefined ? null : doc.nodeAt(pos);
      if (pos === undefined || !node) return;
      // A block two rules of one kind pick is drawn once, by the first.
      const taken = (list: Found[]) => list.some((f) => f.pos === pos);
      const key = `${r}:${k}`;
      const name = node.type.name;
      if (rule.kind === "tabs" && name === SECTION) {
        const bodyAt = pos + 1 + node.child(0).nodeSize;
        const tabs: number[] = [];
        node.child(1).forEach((child, offset) => {
          if (child.type.name === SECTION) tabs.push(bodyAt + 1 + offset);
        });
        if (tabs.length && !taken(m.tabs)) m.tabs.push({ key, pos, kids: tabs });
      } else if (rule.kind === "toggle" && name === SECTION && !taken(m.toggles)) m.toggles.push({ key, pos, closed: rule.start === "closed" });
      else if (rule.kind === "values" && (name === "table" || name === "bullet_list" || name === "ordered_list") && !taken(m.values)) m.values.push({ key, pos });
      // Islands, one for each rule that picks a block (the fit check says
      // where one cannot stand).
      else if (rule.kind === "island" && islandStands(picked)) m.islands.push({ key, pos, rule });
    });
  });
  return m;
}

/* ---------- Following the caret ---------- */

const holds = (doc: ProseNode, pos: number, at: number) => {
  const node = doc.nodeAt(pos);
  return !!node && at > pos && at < pos + node.nodeSize;
};
const isOpen = (st: DrawState, t: Matches["toggles"][number]) => st.toggles[t.key] ?? !t.closed;

/** Nothing a place in `at` is in stays hidden: the tab it is in is shown,
 *  a closed section it is under is opened, a block an island stands in for
 *  is shown, until the caret (`moved`: it is in `at`) leaves it. */
function follow(st: DrawState, doc: ProseNode, at: number[], moved: boolean): DrawState {
  let next = st;
  for (const t of st.matches.tabs) {
    for (const pos of at) {
      const i = t.kids.findIndex((k) => holds(doc, k, pos));
      if (i >= 0 && (next.tabs[t.key] ?? 0) !== i) next = { ...next, tabs: { ...next.tabs, [t.key]: i } };
    }
  }
  for (const t of st.matches.toggles) {
    const node = doc.nodeAt(t.pos);
    if (!node || isOpen(next, t)) continue;
    const bodyAt = t.pos + 1 + node.child(0).nodeSize;
    if (at.some((pos) => pos > bodyAt && holds(doc, t.pos, pos))) next = { ...next, toggles: { ...next.toggles, [t.key]: true } };
  }
  for (const i of st.matches.islands) {
    if (i.rule.place !== "instead") continue;
    const was = next.sources[i.key] === true;
    const shown = at.some((pos) => holds(doc, i.pos, pos)) || (was && !moved);
    if (shown !== was) next = { ...next, sources: { ...next.sources, [i.key]: shown } };
  }
  return next;
}

/* ---------- The decorations ---------- */

/** Names, figures and tasks, wherever they stand, the tabs and toggles,
 *  and the islands (drawn in `islandPage`): read again whenever a block
 *  changes (a table's insides are not walked). */
function decorate(st: DrawState, doc: ProseNode, islandPage: () => string | undefined): DecorationSet {
  const decos: Decoration[] = [];
  const node = (pos: number, attrs: Record<string, string>) => {
    const n = doc.nodeAt(pos);
    if (n) decos.push(Decoration.node(pos, pos + n.nodeSize, attrs));
  };
  doc.descendants((n, pos) => {
    const name = n.type.name;
    if (name === "code_block") {
      if (blockKindOf(n)?.tag === "figure") node(pos, { class: FIGURE_CLASS });
      return false;
    }
    if (name === "table" || n.isTextblock || n.isAtom) return false;
    if (name === PART && n.firstChild) node(pos + 1, { class: String(n.attrs.name) });
    else if (name === "list_item" && n.attrs.checked !== null && n.attrs.checked !== undefined)
      node(pos, { class: "task", "data-checked": n.attrs.checked ? "true" : "false" });
    return true;
  });

  for (const t of st.matches.tabs) {
    const holder = doc.nodeAt(t.pos);
    if (!holder) continue;
    node(t.pos, { "data-tabs": "" });
    const shown = Math.max(0, Math.min(st.tabs[t.key] ?? 0, t.kids.length - 1));
    node(t.kids[shown], { "data-active": "" });
    decos.push(Decoration.widget(t.pos + holder.nodeSize - 2, (view) => addTabButton(view, t.key), { side: 1, key: `add:${t.key}`, ignoreSelection: true }));
  }
  for (const t of st.matches.toggles) node(t.pos, isOpen(st, t) ? { "data-toggle": "", "data-open": "" } : { "data-toggle": "" });
  for (const i of st.matches.islands) {
    const n = doc.nodeAt(i.pos);
    if (!n) continue;
    // Beside the block, outside its part's box where it is named; above
    // keeps to what follows it, below to what is before it.
    const boxed = doc.resolve(i.pos).parent.type.name === PART;
    const below = i.rule.place === "below";
    const at = below ? i.pos + n.nodeSize + (boxed ? 1 : 0) : i.pos - (boxed ? 1 : 0);
    decos.push(islandWidget(at, below ? -1 : 1, i.key, i.rule, islandPage));
    if (i.rule.place === "instead" && !st.sources[i.key]) node(i.pos, { [ISLAND_SOURCE]: "" });
  }
  return DecorationSet.create(doc, decos);
}

/** The + after a tabs holder's tabs: a new tab is a heading a level under
 *  the holder's, at the end of its body, its words selected to be typed
 *  over; its body is what is written under it. */
function addTabButton(view: EditorView, key: string): HTMLElement {
  const add = document.createElement("button");
  add.className = "dk-add-tab";
  add.type = "button";
  add.textContent = "+";
  add.title = "Add a tab";
  add.setAttribute("aria-label", "Add a tab");
  add.addEventListener("mousedown", (event) => {
    event.preventDefault();
    const st = drawKey.getState(view.state);
    const t = st?.matches.tabs.find((x) => x.key === key);
    const holder = t && view.state.doc.nodeAt(t.pos);
    if (!t || !holder || !view.editable) return;
    const level = Math.min(6, Number(holder.attrs.level) + 1);
    const at = t.pos + holder.nodeSize - 2;
    const { schema } = view.state;
    const words = "New tab";
    const tr = view.state.tr.insert(at, schema.nodes.heading.create({ level }, schema.text(words)));
    tr.setSelection(TextSelection.create(tr.doc, at + 1, at + 1 + words.length));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  });
  return add;
}

/* ---------- What a transaction did ---------- */

const isMarkStep = (step: Step) => step instanceof AddMarkStep || step instanceof RemoveMarkStep;

/** Whether a step changes only the words of one textblock: typing. */
function isTyping(step: Step, doc: ProseNode): boolean {
  if (!(step instanceof ReplaceStep)) return false;
  const { from, to, slice } = step as unknown as { from: number; to: number; slice: Slice };
  let blocks = slice.openStart > 0;
  slice.content.forEach((n) => {
    if (n.isBlock) blocks = true;
  });
  const $from = doc.resolve(from);
  return !blocks && $from.parent.isTextblock && $from.sameParent(doc.resolve(to));
}

/** Whether a transaction changed more than the words of textblocks. */
const changesBlocks = (tr: Transaction) => tr.steps.some((step, i) => !isMarkStep(step) && !isTyping(step, tr.docs[i]));

/** Whether a transaction typed in a code block, which may become a figure
 *  or stop being one. */
const typesInCode = (tr: Transaction) =>
  tr.steps.some((step, i) => isTyping(step, tr.docs[i]) && tr.docs[i].resolve((step as unknown as { from: number }).from).parent.type.name === "code_block");

/* ---------- The plugin ---------- */

type Meta = { view?: View | null; tabs?: Record<string, number>; toggles?: Record<string, boolean> };

let editors = 0;

/** The drawing, with `onMoved` told whenever what shows changes with no
 *  edit (a tab shown, a section opened or closed, a block an island stands
 *  in for shown or hidden, the view on or off), so what lines up with the
 *  note (the comments' cards) follows. Islands are drawn in the page
 *  `islandPage` gives (`Backend.islandPage`); none: they say they can't be. */
export const viewDrawPlugin = (onMoved: () => void, islandPage: () => string | undefined) => $prose(() => {
  const id = `dk-view-${++editors}`;
  return new Plugin<DrawState>({
    key: drawKey,
    state: {
      init: () => ({ view: null, matches: NONE, tabs: {}, toggles: {}, sources: {}, decos: DecorationSet.empty }),
      apply(tr, st, _old, state) {
        const meta = tr.getMeta(drawKey) as Meta | undefined;
        let next: DrawState = meta ? { ...st, ...meta } : st;
        const drawn = next.view !== null && isFolded(state);
        if (!drawn) return next.matches === NONE && next.decos === DecorationSet.empty ? next : { ...next, matches: NONE, decos: DecorationSet.empty };
        let redraw = !!meta;
        if (meta?.view !== undefined || st.matches === NONE || (tr.docChanged && changesBlocks(tr))) {
          next = { ...next, matches: matchesOf(state.doc, next.view!) };
          redraw = true;
        } else if (tr.docChanged) {
          redraw ||= typesInCode(tr);
          const map = <T extends Found>(f: T): T => ({ ...f, pos: tr.mapping.map(f.pos) });
          next = {
            ...next,
            matches: {
              tabs: next.matches.tabs.map((t) => ({ ...map(t), kids: t.kids.map((k) => tr.mapping.map(k)) })),
              toggles: next.matches.toggles.map(map),
              values: next.matches.values.map(map),
              islands: next.matches.islands.map(map),
            },
          };
        }
        // The caret, a find's hit when the find moves to it, and the words
        // of a comment made active (its card picked).
        const at: number[] = [];
        const moved = tr.selectionSet || tr.docChanged || redraw;
        if (moved) at.push(state.selection.head);
        const search = tr.getMeta(searchKey) ? getSearchState(state) : undefined;
        const hit = search?.matches[search.current];
        if (hit) at.push(hit.from);
        const active = tr.getMeta(criticActiveKey) as string | null | undefined;
        const words = active ? getThread(state, active)?.ranges[0] : undefined;
        if (words) at.push(words.from);
        if (at.length) {
          const followed = follow(next, state.doc, at, moved);
          if (followed !== next) {
            next = followed;
            redraw = true;
          }
        }
        return { ...next, decos: redraw ? decorate(next, state.doc, islandPage) : next.decos.map(tr.mapping, tr.doc) };
      },
    },
    props: {
      decorations: (state) => drawKey.getState(state)?.decos,
      attributes: (state): Record<string, string> => (drawKey.getState(state)?.view && isFolded(state) ? { id } : {}),
      handleDOMEvents: {
        mousedown(view, event) {
          // The chevron before a toggled section's heading opens and closes
          // it; a press on the heading's words edits them.
          const target = event.target as HTMLElement | null;
          const heading = target?.closest?.("[data-toggle] > :first-child") as HTMLElement | null;
          if (!heading || event.clientX - heading.getBoundingClientRect().left > 26) return false;
          const st = drawKey.getState(view.state);
          const section = heading.parentElement;
          if (!st || !section) return false;
          const pos = view.posAtDOM(section, 0) - 1;
          const t = st.matches.toggles.find((x) => x.pos === pos);
          const node = t && view.state.doc.nodeAt(t.pos);
          if (!t || !node) return false;
          event.preventDefault();
          const open = !isOpen(st, t);
          const tr = view.state.tr.setMeta(drawKey, { toggles: { ...st.toggles, [t.key]: open } } satisfies Meta);
          // A caret in what closes moves to the end of the heading.
          const bodyAt = t.pos + 1 + node.child(0).nodeSize;
          const head = view.state.selection.head;
          if (!open && head > bodyAt && head < t.pos + node.nodeSize) tr.setSelection(TextSelection.near(tr.doc.resolve(bodyAt - 1), -1));
          view.dispatch(tr);
          return true;
        },
      },
    },
    view(editor) {
      // The view's stylesheet, in the page while it is drawn.
      const style = document.createElement("style");
      style.dataset.dkView = id;
      document.head.append(style);
      let drawnView: View | null = null;
      const paint = () => {
        const st = drawKey.getState(editor.state);
        const view = st?.view && isFolded(editor.state) ? st.view : null;
        if (view === drawnView) return;
        drawnView = view;
        style.textContent = view ? viewCss(view, { selector: `#${id}`, animations: `${id}-`, write: editorSelector }) : "";
        // The editor's frame (Crepe's `.milkdown`) says so too: what it
        // draws beside the note (the block handle) is not shown.
        editor.dom.parentElement?.classList.toggle("dk-drawn", view !== null);
      };
      paint();
      return {
        update: (_, prev) => {
          paint();
          const was = drawKey.getState(prev);
          const now = drawKey.getState(editor.state);
          followIslands(editor, now?.matches.islands ?? []);
          if (now?.view !== was?.view || now?.tabs !== was?.tabs || now?.toggles !== was?.toggles || now?.sources !== was?.sources) onMoved();
        },
        destroy: () => {
          style.remove();
          editor.dom.parentElement?.classList.remove("dk-drawn");
          dropIslands(editor);
        },
      };
    },
  });
});

/* ---------- Values ---------- */

// A values holder's cells (a list's items) as they read: their attributes,
// and each column's span on the holder, for its cells to take as `var()`.
// Kept apart from the rest of the drawing, so that an edit anywhere else
// in a long note carries them over as they are, and typing in a cell sets
// that cell and its column's span alone.

/** A holder's cells as read, by column then row (a list is one column; a
 *  table's header row is not read), and the token its decorations carry. */
type Read = { columns: ViewValue[][]; token: object };
type ValuesState = { view: View | null; read: Map<number, Read>; decos: DecorationSet };
const NO_VALUES: ValuesState = { view: null, read: new Map(), decos: DecorationSet.empty };

const valuesKey = new PluginKey<ValuesState>("dk-view-values");

/** A cell's or an item's value as attributes (docs/views.md), in column
 *  `c`: its column's span is its holder's (`spanAttrs`). */
function valueAttrs(v: ViewValue, c: number): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (v.n !== null) attrs.style = `--n:${v.n};--max:var(--dk-max-${c});--min:var(--dk-min-${c});--sum:var(--dk-sum-${c})`;
  if (v.value !== null) attrs["data-value"] = v.value;
  return attrs;
}

/** Each column's span, on the holder, for its cells to take. */
function spanAttrs(columns: ViewValue[][]): Record<string, string> {
  const said: string[] = [];
  columns.forEach((column, c) => {
    const span = valueSpan(column);
    if (span) said.push(`--dk-max-${c}:${span.max};--dk-min-${c}:${span.min};--dk-sum-${c}:${span.sum}`);
  });
  return said.length ? { style: said.join(";") } : {};
}

const isTable = (node: ProseNode) => node.type.name === "table";

/** What a cell says: a table cell's words, an item's first block's. */
const cellWords = (holder: ProseNode, cell: ProseNode) => (isTable(holder) ? cell.textContent : (cell.firstChild?.textContent ?? ""));

/** A holder's cells read from scratch, and their decorations. */
function readHolder(holder: ProseNode, pos: number): { read: Read; decos: Decoration[] } {
  const token = {};
  const columns: ViewValue[][] = [];
  const decos: Decoration[] = [];
  const cell = (node: ProseNode, at: number, c: number, r: number) => {
    const value = viewValue(cellWords(holder, node));
    (columns[c] ??= [])[r] = value;
    decos.push(Decoration.node(at, at + node.nodeSize, valueAttrs(value, c), { dkValues: token }));
  };
  if (isTable(holder)) {
    let r = 0;
    holder.forEach((row, rowOffset) => {
      if (row.type.name === "table_header_row") return;
      row.forEach((node, cellOffset, c) => cell(node, pos + 2 + rowOffset + cellOffset, c, r));
      r++;
    });
  } else holder.forEach((item, offset, r) => cell(item, pos + 1 + offset, 0, r));
  decos.push(Decoration.node(pos, pos + holder.nodeSize, spanAttrs(columns), { dkValues: token, span: true }));
  return { read: { columns, token }, decos };
}

/** The decorations of a holder, by its token. */
const holderDecos = (decos: DecorationSet, holder: ProseNode, pos: number, token: object) =>
  decos.find(pos, pos + holder.nodeSize, (spec) => spec.dkValues === token);

/** Typing at `at` (in the holder at `pos`): its cell's value and its
 *  column's span set again. False where `at` is in no cell of it. */
function retype(doc: ProseNode, pos: number, at: number, read: Map<number, Read>, decos: { set: DecorationSet }): boolean {
  const holder = doc.nodeAt(pos);
  const was = read.get(pos);
  if (!holder || !was) return false;
  // The cell or the item, and where it is: a list's item is a level under
  // the list, a table's cell two.
  const $at = doc.resolve(at);
  let d = $at.depth;
  while (d > 0 && $at.before(d) !== pos) d--;
  const inside = d + (isTable(holder) ? 2 : 1);
  if (d === 0 || $at.depth < inside) return false;
  const cellAt = $at.before(inside);
  let r = $at.index(d);
  let c = 0;
  if (isTable(holder)) {
    if (holder.child(0).type.name === "table_header_row") r--;
    c = $at.index(d + 1);
    if (r < 0) return true; // the header row is not read
  }
  const cell = doc.nodeAt(cellAt);
  if (!cell || !was.columns[c]) return false;
  const value = viewValue(cellWords(holder, cell));
  const old = was.columns[c][r];
  if (old && old.n === value.n && old.value === value.value) return true;
  const columns = was.columns.slice();
  columns[c] = columns[c].slice();
  columns[c][r] = value;
  read.set(pos, { columns, token: was.token });
  const stale = holderDecos(decos.set, holder, pos, was.token).filter((x) => x.from === cellAt || x.spec.span);
  decos.set = decos.set.remove(stale).add(doc, [
    Decoration.node(cellAt, cellAt + cell.nodeSize, valueAttrs(value, c), { dkValues: was.token }),
    Decoration.node(pos, pos + holder.nodeSize, spanAttrs(columns), { dkValues: was.token, span: true }),
  ]);
  return true;
}

export const viewValuesPlugin = $prose(
  () =>
    new Plugin<ValuesState>({
      key: valuesKey,
      state: {
        init: () => NO_VALUES,
        apply(tr, st, _old, state) {
          // The drawing's state is this transaction's: its plugin comes first.
          const draw = drawKey.getState(state);
          const holders = draw?.view && isFolded(state) ? draw.matches.values : [];
          if (!holders.length) return st.read.size ? NO_VALUES : st;
          const doc = state.doc;
          const decos = { set: st.view === draw!.view ? st.decos.map(tr.mapping, doc) : DecorationSet.empty };
          const read = new Map<number, Read>();
          if (st.view === draw!.view) {
            for (const [pos, r] of st.read) {
              const mapped = tr.mapping.mapResult(pos, 1);
              if (!mapped.deleted) read.set(mapped.pos, r);
            }
          }
          // What each step did, where it did it in the document now:
          // typing in a cell sets that cell again; anything else in a
          // holder reads it again.
          const typed: number[] = [];
          const again = new Set<number>();
          tr.steps.forEach((step, i) => {
            if (isMarkStep(step)) return;
            const after = tr.mapping.slice(i + 1);
            if (isTyping(step, tr.docs[i])) {
              typed.push(after.map((step as unknown as { from: number }).from));
              return;
            }
            step.getMap().forEach((_a, _b, from, to) => {
              const a = after.map(from, -1);
              const b = after.map(to, 1);
              for (const v of holders) {
                const node = doc.nodeAt(v.pos);
                if (node && v.pos < b && v.pos + node.nodeSize > a) again.add(v.pos);
              }
            });
          });
          for (const v of holders) if (!read.has(v.pos)) again.add(v.pos);
          for (const at of typed) {
            for (const v of holders) {
              const node = doc.nodeAt(v.pos);
              if (node && !again.has(v.pos) && holds(doc, v.pos, at) && !retype(doc, v.pos, at, read, decos)) again.add(v.pos);
            }
          }
          // What is no longer picked loses its values; what is read again
          // loses what it had.
          for (const [pos, r] of [...read]) {
            const node = doc.nodeAt(pos);
            const picked = holders.some((v) => v.pos === pos);
            if (picked && !again.has(pos)) continue;
            if (node) decos.set = decos.set.remove(holderDecos(decos.set, node, pos, r.token));
            read.delete(pos);
          }
          const added: Decoration[] = [];
          for (const pos of again) {
            const node = doc.nodeAt(pos);
            if (!node) continue;
            const fresh = readHolder(node, pos);
            read.set(pos, fresh.read);
            added.push(...fresh.decos);
          }
          if (added.length) decos.set = decos.set.add(doc, added);
          return { view: draw!.view, read, decos: decos.set };
        },
      },
      props: {
        decorations: (state) => valuesKey.getState(state)?.decos,
      },
    }),
);

/** Draw `view` over the note, or show it plain (null): the fold follows. */
export function showView(editor: EditorView, view: View | null): void {
  setFolded(editor, view !== null);
  if (drawKey.getState(editor.state)?.view !== view) editor.dispatch(editor.state.tr.setMeta(drawKey, { view } satisfies Meta).setMeta("addToHistory", false));
}
