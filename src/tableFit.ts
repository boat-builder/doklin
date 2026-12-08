// A table in the note, drawn a row at a time: how wide its columns are.
//
// A real table is one box. The browser fits its columns to everything in
// them, so a letter typed in one cell has the whole table laid out again,
// and in a table of thousands of cells that is most of what a key costs.
// Here each row is a box of its own (a grid, App.css) and all of them take
// their columns from one list of widths, so nothing in one row moves
// another and the browser skips the rows out of view. The widths are said,
// then, not found by laying the table out:
//
// - a column given a width (a border dragged, tableResize.ts) is that wide;
// - a column with none is as wide as what it holds, as a table's columns
//   always were: at least `COLUMN_MIN`, at most the measure a cell wraps at.
//   What a cell holds is measured as text where it is plain text, and asked
//   of the page where it is anything more (a copy of the cell, laid out
//   alone in `TABLE_MEASURE`). A cell is measured once: its node is the
//   key, and a cell nothing changed is the same node after any change.
//
// The list is written on the table's block as that block's own
// `grid-template-columns`, which the rows take by `inherit` (why it is no
// custom property: docs/architecture.md). One thing writes it, the table's
// `TableDrawing`, which its node view makes. A sheet (tableSheetFrame.ts)
// writes its own list there while it shows the table, and says so.
//
// A change to a table is fitted before it is painted: the node view says
// its table changed, and the plugin here fits what waits once ProseMirror
// has the page in step with the document (for the tables an editor is made
// with, once the editor is on its page). How a table's cells are set can
// change with no change to the table (the note zoomed, a font arrived):
// the page says so (`resized`), and the table is fitted in the next frame.
// Nothing here changes the page from inside a ResizeObserver, but for a
// table that was never drawn: a change there is one frame late for
// everything else that watches the note's size, and the page says so as
// an error.

import type { Node, ResolvedPos } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { holdSelection, paneOf } from "./panePlace";
import { TABLE_CELL_COPY, TABLE_HEAD_COPY, TablePlace, cellCopy, type Near, type TableParts } from "./tablePane";
import { savedWidths } from "./tableSheet";

/** The least a column with no width of its own is drawn. Also what
 *  prosemirror-tables' resizing takes such a column to be (tableResize.ts
 *  hands it this). */
export const COLUMN_MIN = 100;

/** Where copies of cells are measured (a copy is set as a cell is:
 *  `cellCopy`, tablePane.ts). */
export const TABLE_MEASURE = "dk-table-measure";

/** How a cell of one table is set: the font its text is in (`head`: the
 *  text of a cell of the header row, which an editor may set heavier), what
 *  its padding and rules add to what it holds, and the most it is across,
 *  all of that counted, before it wraps. Read from the cells kept for it,
 *  so every number is the stylesheet's. */
type Look = { key: string; font: string; head: string; around: number; most: number; spaced: boolean };

let canvas: CanvasRenderingContext2D | null = null;
// A string's width by font: tables say the same things over and over.
const texts = new Map<string, Map<string, number>>();
const TEXTS_KEPT = 50_000;

function textWidth(font: string, text: string): number {
  if (text === "") return 0;
  let known = texts.get(font);
  if (!known) texts.set(font, (known = new Map()));
  let width = known.get(text);
  if (width === undefined) {
    canvas ??= document.createElement("canvas").getContext("2d");
    if (!canvas) return 0;
    canvas.font = font;
    width = canvas.measureText(text).width;
    if (known.size >= TEXTS_KEPT) known.clear();
    known.set(text, width);
  }
  return width;
}

/** A cell's lines where it is plain text and nothing more (a break starts
 *  another line): what a canvas measures as the page would. Null where the
 *  cell holds anything else. */
function plainLines(cell: Node): string[] | null {
  const block = cell.firstChild;
  if (cell.childCount !== 1 || !block?.isTextblock) return null;
  const lines = [""];
  for (let i = 0; i < block.childCount; i++) {
    const node = block.child(i);
    if (node.isText && node.marks.length === 0) lines[lines.length - 1] += node.text ?? "";
    else if (node.type.name === "hardbreak") lines.push("");
    else return null;
  }
  return lines;
}

const drawings = new WeakMap<Element, TableDrawing>();
const probes = new WeakMap<Element, TableDrawing>();
/** Every drawing of an editor. */
const drawn = new WeakMap<EditorView, Set<TableDrawing>>();
/** The drawings of an editor whose tables changed since they were fitted. */
const waiting = new WeakMap<EditorView, Set<TableDrawing>>();

// What a table measured holds while its cells are set as they were. The
// page says how wide the probe is whenever that changes: the note zoomed,
// a font arrived, the pane was shown at last.
const looks = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const box = entry.borderBoxSize?.[0];
    if (box) probes.get(entry.target)?.resized(box.inlineSize);
  }
});

/** The drawing of the table whose block this is. */
export const drawingOf = (block: Element | null): TableDrawing | null => (block && drawings.get(block)) ?? null;

export class TableDrawing {
  private measure = document.createElement("div");
  private probe = document.createElement("div");
  /** The same of a cell of the header row. */
  private headProbe = document.createElement("div");
  private look: Look | null = null;
  /** A cell's width with nothing in its way, by how cells are set and then
   *  by the cell. A sheet sets cells another way: what the note measured
   *  is still there when it comes back. */
  private known = new Map<string, WeakMap<Node, number>>();
  /** The fitted width of each column that has none of its own. */
  private fitted: number[] = [];
  private drawn = "";
  /** A cell was taken to be as wide as its text because the page had no
   *  answer (a pane not shown): asked again when the page has one. */
  private guessed = false;
  private frame = 0;
  /** Another view of the table writes the list: a sheet. */
  private aside = false;
  private columns: MutationObserver;
  /** The table in its pane: the rows drawn, its room, what lies over it. */
  private place: TablePlace;
  private block: HTMLElement;
  private body: HTMLElement;
  /** How many rows the table had when the pane was last asked which of
   *  them are near. */
  private rows = -1;
  /** The table's own rule down its left, which its columns' widths leave
   *  out: read once the table is on a page. */
  private rule = -1;
  /** The header row is another node since the table was last fitted. */
  private headed = false;
  private gone = false;

  constructor(
    private view: EditorView,
    private getPos: () => number | undefined,
    parts: TableParts,
    table: HTMLTableElement,
    private colgroup: HTMLElement,
    private node: Node,
  ) {
    const { block, body } = parts;
    this.block = block;
    this.body = body;
    this.measure.className = TABLE_MEASURE;
    this.measure.contentEditable = "false";
    this.measure.setAttribute("aria-hidden", "true");
    this.probe.className = TABLE_CELL_COPY;
    this.probe.appendChild(document.createElement("p")).textContent = "0";
    this.headProbe.className = `${TABLE_CELL_COPY} ${TABLE_HEAD_COPY}`;
    this.headProbe.appendChild(document.createElement("p")).textContent = "0";
    this.measure.append(this.probe, this.headProbe);
    // In the table, where a cell's font is set, and after its rows.
    table.append(this.measure);
    drawings.set(block, this);
    probes.set(this.probe, this);
    looks.observe(this.probe);
    // prosemirror-tables' resizing says the width a border is dragged to
    // on the column's own element, and nowhere else until the drag ends.
    this.columns = new MutationObserver(() => this.draw());
    this.columns.observe(colgroup, { attributes: true, attributeFilter: ["style"], childList: true, subtree: true });
    this.place = new TablePlace(parts, view.dom, {
      near: (near) => this.near(near),
      reach: (rows) => {
        if (this.gone) return;
        reachSaid.set(this.view, rows);
        tellNear(this.view);
      },
      head: (column) => this.toHead(column),
    });
    let all = drawn.get(view);
    if (!all) drawn.set(view, (all = new Set()));
    all.add(this);
    this.wait();
  }

  /** The table is another node now: fitted again before it is painted. */
  changed(node: Node): void {
    if (node.firstChild !== this.node.firstChild) this.headed = true;
    this.node = node;
    this.wait();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.gone = true;
    this.place.close();
    drawn.get(this.view)?.delete(this);
    this.columns.disconnect();
    looks.unobserve(this.probe);
    drawings.delete(this.block);
    waiting.get(this.view)?.delete(this);
  }

  /** A sheet shows the table and writes the list of widths itself (true),
   *  or has stopped, and the note's stand again. */
  stand(aside: boolean): void {
    if (aside === this.aside) return;
    this.aside = aside;
    this.drawn = "";
    this.rows = -1;
    // A sheet has the pane to itself, and its header row is its own to
    // keep in view: the pane looks after its rows alone.
    this.place.bare(aside);
    if (!aside) this.fit();
  }

  /** The rows the selection ends in (where each starts): the header row's
   *  copy is not over a header row the selection is in. */
  selected(held: number[]): void {
    let pos: number | undefined;
    try {
      pos = this.getPos();
    } catch {
      return;
    }
    this.place.hold(pos !== undefined && held.includes(pos + 1));
  }

  /** The caret to the end of the header row's cell in a column, and that
   *  cell into view: a press on the header row's copy. */
  private toHead(column: number): void {
    let pos: number | undefined;
    try {
      pos = this.getPos();
    } catch {
      return;
    }
    const row = this.node.firstChild;
    if (pos === undefined || !row || column < 0 || column >= row.childCount) return;
    let cell = pos + 2;
    for (let i = 0; i < column; i++) cell += row.child(i).nodeSize;
    // The focus first: an editor without it leaves the page's selection
    // where it is, and then scrolls to nothing.
    this.view.focus();
    const state = this.view.state;
    const end = state.doc.resolve(cell + row.child(column).nodeSize - 1);
    this.view.dispatch(state.tr.setSelection(Selection.near(end, -1)).scrollIntoView());
    // A note that cannot be edited takes no focus: its cell is shown all
    // the same.
    if (!this.view.editable) this.body.firstElementChild?.children[column]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /** The rows near what the pane shows, for the plugin to keep drawn. */
  private near(near: Near): void {
    // A table that is gone has no place to say them for: the plugin drops
    // its rows with the table.
    if (this.gone) return;
    let pos: number | undefined;
    try {
      pos = this.getPos();
    } catch {
      return;
    }
    if (pos === undefined) return;
    let said = nearSaid.get(this.view);
    if (!said) nearSaid.set(this.view, (said = new Map()));
    said.set(pos, near);
    tellNear(this.view);
  }

  /** The page's word on the probe: a "0" in a cell's font, with a cell's
   *  padding and rules. Where its width is not what the look read says it
   *  should be, the look is stale and so is everything measured by it. */
  resized(inline: number): void {
    // A pane not shown has no width to say.
    if (!(inline > 0)) return;
    // A sheet's cells are set another way: only its pane may be new.
    if (this.aside) {
      this.place.place(false);
      return;
    }
    const look = this.look;
    const stale = !look || Math.abs(inline - (textWidth(look.font, "0") + look.around)) > 0.5;
    if (!stale && !this.guessed) {
      // Put on a page as it was drawn: only its pane is new.
      this.place.place(false);
      return;
    }
    if (stale && look) {
      texts.delete(look.font);
      texts.delete(look.head);
      this.known.delete(look.key);
    }
    if (stale) this.look = null;
    // Never drawn (its editor was made off the page): now, before it is
    // first painted.
    if (this.drawn === "") this.fit();
    else if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.fit();
      });
  }

  private wait(): void {
    let set = waiting.get(this.view);
    if (!set) waiting.set(this.view, (set = new Set()));
    set.add(this);
  }

  private read(): Look | null {
    if (!this.probe.isConnected) return null;
    const cell = getComputedStyle(this.probe);
    const text = getComputedStyle(this.probe.firstElementChild as Element);
    if (!text.fontSize || !text.fontFamily) return null;
    const px = (value: string) => parseFloat(value) || 0;
    const fontOf = (set: CSSStyleDeclaration) => `${set.fontStyle} ${set.fontWeight} ${set.fontSize} ${set.fontFamily}`;
    const font = fontOf(text);
    const head = fontOf(getComputedStyle(this.headProbe.firstElementChild as Element));
    const around = px(cell.paddingLeft) + px(cell.paddingRight) + px(cell.borderLeftWidth) + px(cell.borderRightWidth);
    const most = px(cell.maxWidth) || Infinity;
    // Letters the page spaces apart are the page's to measure.
    const spaced = px(text.letterSpacing) !== 0 || px(text.wordSpacing) !== 0;
    return { key: `${font}|${head}|${around}|${most}|${spaced}`, font, head, around, most, spaced };
  }

  /** The widths of the columns that have none of their own, and the list
   *  drawn. Reads the page only for cells that are more than plain text
   *  and were not asked about before. Then the pane is told the table is
   *  drawn. */
  fit(): void {
    // A sheet writes the list itself.
    if (!this.aside) {
      if (this.headed) {
        this.headed = false;
        this.place.header();
      }
      if (this.widths()) this.draw();
    }
    // Last, so that a pane that looks at the table now sees its columns as
    // they will be painted: the page is laid out for it there and then. A
    // table with more rows or fewer, or laid out another way, is looked
    // at again.
    const rows = this.node.childCount;
    this.place.place(rows !== this.rows);
    this.rows = rows;
  }

  /** The widths of the columns that have none of their own, into
   *  `fitted`. False where the table is not on a page yet: the probe says
   *  when it is. */
  private widths(): boolean {
    const table = this.node;
    const saved = savedWidths(table);
    const open = new Map<number, number>();
    saved.forEach((width, col) => {
      if (!(width > 0)) open.set(col, 0);
    });
    if (open.size > 0) {
      const look = (this.look ??= this.read());
      if (!look) return false;
      let known = this.known.get(look.key);
      if (!known) this.known.set(look.key, (known = new WeakMap()));
      const ask: { cell: Node; col: number; row: number; at: number }[] = [];
      for (let r = 0; r < table.childCount; r++) {
        const row = table.child(r);
        let col = 0;
        for (let c = 0; c < row.childCount; c++) {
          const cell = row.child(c);
          const span = cell.attrs.colspan as number;
          if (span === 1 && open.has(col)) {
            let width = known.get(cell);
            if (width === undefined) {
              const lines = look.spaced ? null : plainLines(cell);
              if (lines) {
                const font = cell.type.name === "table_header" ? look.head : look.font;
                let longest = 0;
                for (const line of lines) longest = Math.max(longest, textWidth(font, line));
                width = Math.min(longest + look.around, look.most);
                known.set(cell, width);
              } else ask.push({ cell, col, row: r, at: c });
            }
            if (width !== undefined && width > (open.get(col) as number)) open.set(col, width);
          }
          col += span;
        }
      }
      this.guessed = false;
      if (ask.length > 0) {
        const copies = ask.map(({ row, at }) => {
          const el = this.body.children[row]?.children[at];
          if (!el || (el.nodeName !== "TD" && el.nodeName !== "TH")) return null;
          return cellCopy(el);
        });
        this.measure.append(...copies.filter((copy) => copy !== null));
        ask.forEach(({ cell, col }, i) => {
          let width = copies[i]?.getBoundingClientRect().width ?? 0;
          // A pane not shown lays nothing out: the text's width stands in,
          // and the cell is asked about again once the pane is shown.
          if (width > 0) known.set(cell, width);
          else {
            this.guessed = true;
            const font = cell.type.name === "table_header" ? look.head : look.font;
            width = Math.min(textWidth(font, cell.textContent) + look.around, look.most);
          }
          if (width > (open.get(col) as number)) open.set(col, width);
        });
        this.measure.replaceChildren(this.probe, this.headProbe);
      }
    }
    this.fitted = saved.map((_, col) => (open.has(col) ? Math.max(COLUMN_MIN, Math.ceil(open.get(col) as number)) : 0));
    return true;
  }

  /** The list as it stands: the width a column's own element says (a saved
   *  one, or the one a border is being dragged to), else the fitted one. */
  private draw(): void {
    if (this.aside) return;
    const columns = this.colgroup.children;
    const widths: string[] = [];
    for (let col = 0; col < Math.max(columns.length, this.fitted.length); col++) {
      const said = parseFloat((columns[col] as HTMLElement | undefined)?.style.width ?? "");
      widths.push(`${said > 0 ? said : this.fitted[col] || COLUMN_MIN}px`);
    }
    const list = widths.join(" ");
    if (list === this.drawn) return;
    this.drawn = list;
    this.block.style.gridTemplateColumns = list;
    if (this.rule < 0 && this.body.isConnected) this.rule = parseFloat(getComputedStyle(this.body).borderLeftWidth) || 0;
    let wide = Math.max(0, this.rule);
    for (const width of widths) wide += parseFloat(width);
    this.place.width(wide);
  }
}

/** The class of a row the browser never leaves undrawn (App.css): a row
 *  near what the pane shows (tablePane.ts), and a row an end of the
 *  selection is in. WebKit puts a caret set in a row it has not drawn yet
 *  at the next place it has drawn, after the table: the row moved, the row
 *  an undo brought back, the row a search went to. That row is marked in
 *  the same update that puts the selection in it. */
export const ROW_KEPT = "dk-row-kept";

/** The rows kept drawn. Each table's rows near what its pane shows (by
 *  where the table starts; tablePane.ts says which). And the rows each end
 *  of the selection is in (`held`: where each starts) with the rows a pane
 *  could show along with them (`span` rows each way): a selection set far
 *  from what the pane shows is scrolled to in the same update, and a row
 *  never drawn is taken for one line high until it is. Drawn before the
 *  scroll, the rows around it are the height they will be: the selection
 *  is where the scroll put it. */
type Kept = { held: number[]; span: number; near: Map<number, { first: number; last: number }>; set: DecorationSet };
/** What the tables of an editor say to its plugin. */
type Said = { near?: Map<number, Near>; span?: number };

const fitKey = new PluginKey<Kept>("doklin-table-fit");
/** What the tables of an editor said is near, not yet told to its plugin. */
const nearSaid = new WeakMap<EditorView, Map<number, Near>>();
/** How many rows its pane holds at most, likewise. */
const reachSaid = new WeakMap<EditorView, number>();
const telling = new WeakSet<EditorView>();

/** Tells the plugin, once whatever runs now has returned: a table says
 *  its rows from inside an update of the editor too, which is no place to
 *  start another. Still before anything is painted, and once for all the
 *  tables that said theirs meanwhile. */
function tellNear(view: EditorView): void {
  if (telling.has(view)) return;
  telling.add(view);
  queueMicrotask(() => {
    telling.delete(view);
    const said: Said = { near: nearSaid.get(view), span: reachSaid.get(view) };
    nearSaid.delete(view);
    reachSaid.delete(view);
    if (view.isDestroyed || (!said.near?.size && said.span === undefined)) return;
    view.dispatch(view.state.tr.setMeta(fitKey, said));
  });
}

function kept(state: EditorState, prev: Kept | null, tr: Transaction | null): Kept {
  const said = tr?.getMeta(fitKey) as Said | undefined;
  const span = said?.span ?? prev?.span ?? 0;
  // Every row an end of the selection is in: a table in a cell is in a
  // row of the table around it.
  const held: number[] = [];
  const ends: { $pos: ResolvedPos; depth: number }[] = [];
  for (const $pos of [state.selection.$anchor, state.selection.$head])
    for (let depth = $pos.depth; depth > 0; depth--)
      if ($pos.node(depth).type.spec.tableRole === "row") {
        const at = $pos.before(depth);
        if (held.includes(at)) continue;
        held.push(at);
        ends.push({ $pos, depth });
      }
  let near = prev?.near ?? new Map<number, { first: number; last: number }>();
  if ((tr?.docChanged && near.size > 0) || said?.near) {
    const next = new Map<number, { first: number; last: number }>();
    for (const [pos, rows] of near) {
      // A table is known by where it starts: followed through the change,
      // and dropped with the table (what comes after a table that is gone
      // may be another).
      const to = tr?.docChanged ? tr.mapping.mapResult(pos) : null;
      if (to?.deletedAfter) continue;
      const at = to ? to.pos : pos;
      if (state.doc.nodeAt(at)?.type.spec.tableRole === "table") next.set(at, rows);
    }
    for (const [pos, rows] of said?.near ?? [])
      if (rows) next.set(pos, rows);
      else next.delete(pos);
    near = next;
  }
  if (prev && !tr?.docChanged && near === prev.near && span === prev.span && held.length === prev.held.length && held.every((at, i) => at === prev.held[i])) return prev;
  const marks: Decoration[] = [];
  const marked = new Set<number>();
  const mark = (at: number, size: number) => {
    if (marked.has(at)) return;
    marked.add(at);
    marks.push(Decoration.node(at, at + size, { class: ROW_KEPT }));
  };
  for (const [pos, rows] of near) {
    const table = state.doc.nodeAt(pos);
    if (!table) continue;
    let at = pos + 1;
    for (let row = 0; row < table.childCount && row <= rows.last; row++) {
      const size = table.child(row).nodeSize;
      if (row >= rows.first) mark(at, size);
      at += size;
    }
  }
  for (const { $pos, depth } of ends) {
    const table = $pos.node(depth - 1);
    const index = $pos.index(depth - 1);
    const start = $pos.before(depth);
    mark(start, table.child(index).nodeSize);
    for (let row = index - 1, at = start; row >= 0 && row >= index - span; row--) {
      const size = table.child(row).nodeSize;
      at -= size;
      mark(at, size);
    }
    for (let row = index + 1, at = start + table.child(index).nodeSize; row < table.childCount && row <= index + span; row++) {
      const size = table.child(row).nodeSize;
      mark(at, size);
      at += size;
    }
  }
  return { held, span, near, set: marks.length > 0 ? DecorationSet.create(state.doc, marks) : DecorationSet.empty };
}

/** Each editor's pane, as last found. */
const panes = new WeakMap<EditorView, HTMLElement>();

function paneFor(view: EditorView): HTMLElement | null {
  let pane = panes.get(view) ?? null;
  if (pane?.contains(view.dom)) return pane;
  pane = paneOf(view.dom);
  if (pane) panes.set(view, pane);
  else panes.delete(view);
  return pane;
}

/** Fits the tables that changed, once the page is in step with the
 *  document and before any of it is painted, and keeps drawn the rows the
 *  selection ends in and the rows near what the pane shows. */
export function tableFitPlugin(): Plugin<Kept> {
  return new Plugin<Kept>({
    key: fitKey,
    state: {
      init: (_, state) => kept(state, null, null),
      apply: (tr, prev, _old, state) => (tr.docChanged || tr.selectionSet || tr.getMeta(fitKey) ? kept(state, prev, tr) : prev),
    },
    props: {
      decorations: (state) => fitKey.getState(state)?.set,
      // The editor is about to scroll to its selection, by where that is
      // now. Rows near it that were never drawn are drawn in the frames
      // that follow, and are not the height they were taken for: where
      // the pane did scroll, the selection is held where that put it until
      // they are (panePlace.ts).
      handleScrollToSelection: (view) => {
        const pane = drawn.get(view)?.size ? paneFor(view) : null;
        if (!pane) return false;
        const top = pane.scrollTop;
        queueMicrotask(() => {
          if (!view.isDestroyed && pane.scrollTop !== top) holdSelection(view, pane);
        });
        return false;
      },
    },
    view: (view) => {
      const fit = () => {
        const set = waiting.get(view);
        if (!set || set.size === 0) return;
        const all = [...set];
        set.clear();
        for (const drawing of all) drawing.fit();
      };
      // The rows the selection ends in, told to every table when they are
      // others.
      let held: number[] = [];
      const hold = () => {
        const now = fitKey.getState(view.state)?.held ?? [];
        if (now.length === held.length && now.every((at, i) => at === held[i])) return;
        held = now;
        for (const drawing of drawn.get(view) ?? []) drawing.selected(now);
      };
      // The tables the editor is made with. Not yet: while an editor is
      // being made its element is not where its styles find it (Milkdown
      // puts it in its own block from a plugin of its own, after this
      // one). Once whatever made it has returned it is, and nothing has
      // been painted.
      queueMicrotask(() => {
        fit();
        hold();
      });
      return {
        update: () => {
          fit();
          hold();
        },
      };
    },
  });
}
