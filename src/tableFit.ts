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

import type { Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, type EditorState } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { savedWidths } from "./tableSheet";
import { TableSteady } from "./tableSteady";

/** The least a column with no width of its own is drawn. Also what
 *  prosemirror-tables' resizing takes such a column to be (tableResize.ts
 *  hands it this). */
export const COLUMN_MIN = 100;

/** Where copies of cells are measured, and what a copy is called
 *  (App.css sets a copy as it sets a cell). */
export const TABLE_MEASURE = "dk-table-measure";
export const TABLE_CELL_COPY = "dk-table-cell";

/** How a cell of one table is set: the font its text is in, what its
 *  padding and rules add to what it holds, and the most it is across, all
 *  of that counted, before it wraps. Read from the cell kept for it, so every number is the
 *  stylesheet's. */
type Look = { key: string; font: string; around: number; most: number; spaced: boolean };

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
  private steady: TableSteady;

  constructor(
    private view: EditorView,
    private block: HTMLElement,
    table: HTMLTableElement,
    private colgroup: HTMLElement,
    private body: HTMLElement,
    private node: Node,
  ) {
    this.measure.className = TABLE_MEASURE;
    this.measure.contentEditable = "false";
    this.measure.setAttribute("aria-hidden", "true");
    this.probe.className = TABLE_CELL_COPY;
    this.probe.appendChild(document.createElement("p")).textContent = "0";
    this.measure.append(this.probe);
    // In the table, where a cell's font is set, and after its rows.
    table.append(this.measure);
    drawings.set(block, this);
    probes.set(this.probe, this);
    looks.observe(this.probe);
    // prosemirror-tables' resizing says the width a border is dragged to
    // on the column's own element, and nowhere else until the drag ends.
    this.columns = new MutationObserver(() => this.draw());
    this.columns.observe(colgroup, { attributes: true, attributeFilter: ["style"], childList: true, subtree: true });
    this.steady = new TableSteady(block, body);
    this.wait();
  }

  /** The table is another node now: fitted again before it is painted. */
  changed(node: Node): void {
    this.node = node;
    this.wait();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.steady.leave();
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
    this.steady.forget();
    if (!aside) this.fit();
  }

  /** The page's word on how wide the probe is: a "0" in a cell's font, with
   *  a cell's padding and rules. Where that is not what the look read says
   *  it should be, the look is stale and so is everything measured by it. */
  resized(inline: number): void {
    // A sheet's cells are set another way, and a pane not shown has no
    // width to say.
    if (this.aside || !(inline > 0)) return;
    const look = this.look;
    const stale = !look || Math.abs(inline - (textWidth(look.font, "0") + look.around)) > 0.5;
    if (!stale && !this.guessed) return;
    if (stale && look) {
      texts.delete(look.font);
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
    const font = `${text.fontStyle} ${text.fontWeight} ${text.fontSize} ${text.fontFamily}`;
    const around = px(cell.paddingLeft) + px(cell.paddingRight) + px(cell.borderLeftWidth) + px(cell.borderRightWidth);
    const most = px(cell.maxWidth) || Infinity;
    // Letters the page spaces apart are the page's to measure.
    const spaced = px(text.letterSpacing) !== 0 || px(text.wordSpacing) !== 0;
    return { key: `${font}|${around}|${most}|${spaced}`, font, around, most, spaced };
  }

  /** The widths of the columns that have none of their own, and the list
   *  drawn. Reads the page only for cells that are more than plain text
   *  and were not asked about before. */
  fit(): void {
    this.steady.join();
    if (this.aside) return;
    const table = this.node;
    const saved = savedWidths(table);
    const open = new Map<number, number>();
    saved.forEach((width, col) => {
      if (!(width > 0)) open.set(col, 0);
    });
    if (open.size > 0) {
      const look = (this.look ??= this.read());
      // Not on a page yet: the probe says when it is.
      if (!look) return;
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
                let longest = 0;
                for (const line of lines) longest = Math.max(longest, textWidth(look.font, line));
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
          const copy = document.createElement("div");
          copy.className = TABLE_CELL_COPY;
          for (const child of el.childNodes) copy.append(child.cloneNode(true));
          return copy;
        });
        this.measure.append(...copies.filter((copy) => copy !== null));
        ask.forEach(({ cell, col }, i) => {
          let width = copies[i]?.getBoundingClientRect().width ?? 0;
          // A pane not shown lays nothing out: the text's width stands in,
          // and the cell is asked about again once the pane is shown.
          if (width > 0) known.set(cell, width);
          else {
            this.guessed = true;
            width = Math.min(textWidth(look.font, cell.textContent) + look.around, look.most);
          }
          if (width > (open.get(col) as number)) open.set(col, width);
        });
        this.measure.replaceChildren(this.probe);
      }
    }
    this.fitted = saved.map((_, col) => (open.has(col) ? Math.max(COLUMN_MIN, Math.ceil(open.get(col) as number)) : 0));
    this.draw();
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
  }
}

/** The class of a row an end of the selection is in: a row the browser
 *  never leaves undrawn (App.css). WebKit puts a caret set in a row it has
 *  not drawn yet at the next place it has drawn, after the table: the row
 *  moved, the row an undo brought back, the row a search went to. The row
 *  is marked in the same update that puts the selection in it. */
export const ROW_KEPT = "dk-row-kept";

type Kept = { rows: number[]; set: DecorationSet };

function keptRows(state: EditorState, prev: Kept | null, changed: boolean): Kept {
  const rows: number[] = [];
  for (const $pos of [state.selection.$anchor, state.selection.$head])
    for (let depth = $pos.depth; depth > 0; depth--)
      if ($pos.node(depth).type.spec.tableRole === "row") {
        const at = $pos.before(depth);
        if (!rows.includes(at)) rows.push(at);
        break;
      }
  if (prev && !changed && rows.length === prev.rows.length && rows.every((at, i) => at === prev.rows[i])) return prev;
  if (rows.length === 0) return { rows, set: DecorationSet.empty };
  const marks = rows.map((at) => Decoration.node(at, at + (state.doc.nodeAt(at)?.nodeSize ?? 0), { class: ROW_KEPT }));
  return { rows, set: DecorationSet.create(state.doc, marks) };
}

/** Fits the tables that changed, once the page is in step with the
 *  document and before any of it is painted, and keeps the rows the
 *  selection ends in drawn. */
export function tableFitPlugin(): Plugin<Kept> {
  const key = new PluginKey<Kept>("doklin-table-fit");
  return new Plugin<Kept>({
    key,
    state: {
      init: (_, state) => keptRows(state, null, true),
      apply: (tr, prev, _old, state) => (tr.docChanged || tr.selectionSet ? keptRows(state, prev, tr.docChanged) : prev),
    },
    props: {
      decorations: (state) => key.getState(state)?.set,
    },
    view: (view) => {
      const fit = () => {
        const set = waiting.get(view);
        if (!set || set.size === 0) return;
        const all = [...set];
        set.clear();
        for (const drawing of all) drawing.fit();
      };
      // The tables the editor is made with. Not yet: while an editor is
      // being made its element is not where its styles find it (Milkdown
      // puts it in its own block from a plugin of its own, after this
      // one). Once whatever made it has returned it is, and nothing has
      // been painted.
      queueMicrotask(fit);
      return { update: fit };
    },
  });
}
