// A sheet's frame: the row numbers down the left, the strip across the top,
// the corner where they meet, and the widths its columns are drawn at.
//
// The numbers and the strip are the sheet's grips: what the two grips
// beside a caret are in the note, here always there, one for every row in
// view (the header row's has no number: rows are counted from the first
// under it) and one for every column. They are made here and do what a grip
// does (tableGrips.ts wires each: a click selects the line, a click on a
// selected one or a right-click asks for its menu, a drag moves it). The
// strip also holds each column's right edge, which is dragged to resize
// the column and double-clicked to fit it.
//
// All of it lies over the editor, as the note's grips do, in the same
// place in the page: beside ProseMirror's element, never inside the table.
// The strip is stuck to the top of the scroller and the numbers to its
// left, so they move with the cells without anything being placed again
// while the sheet scrolls; only the numbers themselves are made for the
// rows in view and their neighbours, since a sheet has thousands of rows.
//
// What the table says is frozen (tableColour.ts) stays in view with the
// frame: the header row under the strip, the first column beside the
// numbers. The cells stick themselves (styles/sheet.css, by the classes
// the editor gives the table); the frame says the same on its own element
// for its own pieces (`has-frozen-header`: the corner reaches down the
// header row, over the numbers that pass under it; `has-frozen-column`:
// the first column's piece of the strip and its strip of spare cells stay
// too), and leaves what is frozen out of what it counts as scrolled.
//
// The frame also draws the sheet's spare cells (tableSpare.ts): the grid
// goes on past the table's last column and under its last row, as far as
// fills the pane wherever the sheet is scrolled to. Beside the table's rows
// a spare stretch is each row's own, a last column of the row's grid that
// the row draws (styles/sheet.css), so it is as tall as its row whatever
// the row holds. Under the table the spare rows are one box of the frame's,
// with a strip under every column of the table and one under the spare
// columns. That box lies over room the table itself keeps under its rows
// (how much is written on the table's block, beside its widths), so a
// frozen header row, which stays in view for as long as its table is tall,
// stays over the spare rows too. None of it is in the note: a spare cell is told
// from a point of the window, and the one selected is outlined, by where
// it would be.
//
// The widths are the frame's to say because rows are boxes of their own:
// every row takes its columns from one list of widths, which the frame
// writes on the table's block as that block's own `grid-template-columns`
// and the rows take by name (`inherit`, styles/sheet.css). A width saved
// for the note is drawn at the sheet's scale; a column with none is as
// wide as its cells need, measured once when the sheet is shown, and one
// that holds nothing is as wide as a spare column. Columns that come at the
// table's end later (typed or pasted past it) are measured then, and the
// others stay as they were drawn: the cell being typed in does not move.
//
// Nothing the frame measures is a custom property on anything above the
// rows. One there is handed down to every cell, and WebKit styles all of
// them again for each change: five times for a sheet shown, once a frame
// for a column dragged wider. What the frame's own pieces need is set on
// those pieces, and what the one open cell needs is part of how it looks
// (`setMeasured`, tableSheet.ts).

import type { Node } from "@milkdown/kit/prose/model";
import { CellSelection, TableMap } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { selectedLines } from "./tableCommands";
import {
  DRAG_MIN,
  FIT_MAX,
  FIT_MIN,
  SHEET_SCALE,
  coveredBy,
  focusSheet,
  pressSpare,
  savedWidths,
  setMeasured,
  setSheetWidths,
  sheetOf,
} from "./tableSheet";
import { SPARE_COLUMNS, SPARE_ROWS, spareGridBy, spareOf, type SpareGrid } from "./tableSpare";
import { drawingOf } from "./tableFit";
import { paneOf, portOf, scrollOf, watchPort } from "./panePlace";

type Axis = "row" | "column";
/** A grip as tableGrips.ts keeps one: the frame says which line it is. */
export type FrameGrip = { el: HTMLButtonElement; axis: Axis; line: { pos: number; index: number } | null };
/** Makes a button a grip: pressed, dragged and right-clicked as one. */
export type GripMaker = (el: HTMLButtonElement, axis: Axis) => FrameGrip;

// Rows beyond the ones in view that have their numbers ready, each way.
const ROWS_AHEAD = 12;
// Rows beyond the ones in view whose selected cells are marked, and how
// close to the end of them the view comes before they are moved on.
const ROWS_MARKED = 80;
const ROWS_MARGIN = 24;
// Room a fitted column leaves around its longest cell: the cell's padding,
// its rule, and a little for what a measure of plain text cannot see.
const FIT_ROOM = 22;

const DOTS =
  '<svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true"><path d="M2 2h.01M6 2h.01M10 2h.01M2 6h.01M6 6h.01M10 6h.01"/></svg>';

const div = (className: string): HTMLDivElement => {
  const el = document.createElement("div");
  el.className = className;
  return el;
};

function button(className: string, label: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.tabIndex = -1;
  el.className = className;
  el.setAttribute("aria-label", label);
  // A press here is never the editor's: the selection and the focus stay.
  el.addEventListener("mousedown", (event) => event.preventDefault());
  return el;
}

/* ---------- Measuring ---------- */

let canvas: CanvasRenderingContext2D | null = null;

/** How wide each of `columns` has to be to show the longest thing in it on
 *  one line, in the sheet's pixels. Text is measured as text, in the font a
 *  cell of this sheet has: no row is laid out for it. */
function fitted(view: EditorView, pos: number, table: Node, columns: number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (columns.length === 0) return out;
  const block = view.nodeDOM(pos);
  const sample = block instanceof HTMLElement ? block.querySelector("td") : null;
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas || !sample) {
    for (const col of columns) out.set(col, 120);
    return out;
  }
  const style = getComputedStyle(sample);
  // A column that holds nothing is a spare column's width: one made by
  // typing past the table is where, and as wide as, the cell typed in.
  const empty = parseFloat(style.getPropertyValue("--dk-sheet-spare")) || FIT_MIN;
  const plain = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const strong = `${style.fontStyle} 600 ${style.fontSize} ${style.fontFamily}`;
  const known = new Map<string, number>();
  const measure = (text: string, bold: boolean): number => {
    const key = bold ? `b${text}` : text;
    let width = known.get(key);
    if (width === undefined) {
      (canvas as CanvasRenderingContext2D).font = bold ? strong : plain;
      width = (canvas as CanvasRenderingContext2D).measureText(text).width;
      known.set(key, width);
    }
    return width;
  };
  // The longest line of a cell: a line break in it starts another.
  const lineOf = (cell: Node): number => {
    let longest = 0;
    let line = 0;
    cell.firstChild?.forEach((node) => {
      if (node.type.name === "hardbreak") {
        longest = Math.max(longest, line);
        line = 0;
      } else if (node.isText) {
        const bold = node.marks.some((mark) => mark.type.name === "strong");
        const code = node.marks.some((mark) => mark.type.name === "inlineCode");
        line += measure(node.text ?? "", bold) + (code ? 8 : 0);
      } else {
        line += measure(node.type.spec.leafText?.(node) ?? node.textContent, false) + 6;
      }
    });
    return Math.max(longest, line);
  };
  const widest = new Map(columns.map((col) => [col, 0]));
  table.forEach((row) => {
    for (const col of columns) {
      const cell = col < row.childCount ? row.child(col) : null;
      if (cell) widest.set(col, Math.max(widest.get(col) as number, lineOf(cell)));
    }
  });
  for (const [col, width] of widest) {
    out.set(col, width > 0 ? Math.min(FIT_MAX, Math.max(FIT_MIN, Math.ceil(width) + FIT_ROOM)) : empty);
  }
  return out;
}

/** Columns of the sheet shown made as wide as what they hold: these, or
 *  all of them. The widths are the table's (the note draws them too), and
 *  it is one step to undo. */
export function fitSheetColumns(view: EditorView, columns?: number[]): void {
  const sheet = sheetOf(view.state);
  if (!sheet) return;
  const all = Array.from({ length: TableMap.get(sheet.table).width }, (_, col) => col);
  setSheetWidths(fitted(view, sheet.pos, sheet.table, columns ?? all))(view.state, view.dispatch);
}

/** Whether a header row begins with the very cells another has: nothing
 *  but cells after them was added. */
function startsWith(row: Node | null, cells: Node | null): boolean {
  if (!row || !cells || row.childCount < cells.childCount) return false;
  for (let i = 0; i < cells.childCount; i++) if (row.child(i) !== cells.child(i)) return false;
  return true;
}

/* ---------- The frame ---------- */

export class SheetFrame {
  private strip = div("sheet-strip");
  private corner = button("sheet-corner", "Select every cell");
  private gutter = div("sheet-gutter");
  private rail = div("sheet-rail");
  private more = div("sheet-more");
  /** The spare cells: the rows under the table (a strip under each of its
   *  columns, and one under the spare columns), their numbers, the spare
   *  columns' part of the strip across the top, and the outline of the one
   *  selected where it is under the table (beside a row, the row draws it). */
  private under = div("sheet-spare");
  private unders: HTMLDivElement[] = [];
  private underMore = div("sheet-spare-more");
  private stripMore = div("sheet-strip-more");
  private spareNumbers = div("sheet-spare-numbers");
  private spareOn = div("sheet-spare-on");
  /** How many spare rows and columns it takes to fill the pane. */
  private fill = { rows: SPARE_ROWS, cols: SPARE_COLUMNS };
  /** How many are drawn: as many as fill the pane, and as many as reach
   *  the one selected. */
  private spare = { rows: 0, cols: 0 };
  /** The room the table's block was last told to keep under its rows. */
  private room = "";
  private pieces: { grip: FrameGrip; column: HTMLDivElement; edge: HTMLDivElement }[] = [];
  private numbers = new Map<number, FrameGrip>();
  private host: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  /** The sheet the frame is drawn for. */
  private shown: string | null = null;
  /** What columns with no width of their own are drawn at, for which sheet
   *  that was measured, and the table's header row as it is now: columns
   *  added after its cells are told by it. */
  private auto: { id: string; widths: number[]; header: Node | null } | null = null;
  private widths: number[] = [];
  private drawn = "";
  /** The table's block the widths are written on. */
  private block: HTMLElement | null = null;
  /** A column being dragged wider or narrower, and how wide it is now. */
  private live: { col: number; width: number } | null = null;
  private head = 0;
  private scrolled = 0;
  /** Ends the watch on how much of the sheet the pane shows: the edge that
   *  says more columns lie to the right is as tall and as far along as
   *  that. */
  private unwatch: (() => void) | null = null;

  constructor(
    private view: EditorView,
    private grip: GripMaker,
    /** A right-click on the spare rows under the table. */
    spareMenu: (event: MouseEvent) => void,
  ) {
    this.corner.addEventListener("click", () => this.selectAll());
    this.strip.append(this.corner, this.stripMore);
    this.rail.append(this.spareNumbers);
    this.gutter.append(this.rail);
    this.under.append(this.underMore);
    // The rows under the table are outside the editor: it does not hear a
    // press on them, or a right-click.
    this.under.addEventListener("mousedown", (event) => pressSpare(this.view, event));
    this.under.addEventListener("contextmenu", spareMenu);
    spareGridBy(view, () => this.grid());
    coveredBy(view, () => {
      const frozen = sheetOf(this.view.state)?.frozen;
      return {
        top: this.strip.offsetHeight + (frozen?.header ? this.head : 0),
        left: this.gutter.offsetWidth + (frozen?.column ? (this.widths[0] ?? 0) : 0),
      };
    });
  }

  destroy() {
    cancelAnimationFrame(this.scrolled);
    this.leave();
  }

  /** The widths and the frame's place in the page, as soon as the editor's
   *  state says a sheet is shown: before anything is painted. Nothing here
   *  reads the page. */
  sync(view: EditorView) {
    this.view = view;
    const sheet = sheetOf(view.state);
    if (!sheet) {
      this.leave();
      return;
    }
    const host = view.dom.parentElement;
    if (host !== this.host) {
      this.leave();
      this.host = host;
      host?.classList.add("is-sheet");
      host?.insertBefore(this.gutter, view.dom);
      host?.insertBefore(this.strip, this.gutter);
      host?.insertBefore(this.more, this.strip);
      host?.insertBefore(this.under, view.dom.nextSibling);
      // The pane the note is in: the Mac's own box for it, the page itself
      // on an iPad.
      this.scroller = paneOf(view.dom);
      if (this.scroller) {
        scrollOf(this.scroller).addEventListener("scroll", this.onScroll, { passive: true });
        this.unwatch = watchPort(this.scroller, () => this.sized());
      }
    }
    if (this.shown !== sheet.id) {
      this.shown = sheet.id;
      this.auto = null;
      this.drawn = "";
    }
    host?.classList.toggle("has-frozen-header", sheet.frozen.header);
    host?.classList.toggle("has-frozen-column", sheet.frozen.column);
    const saved = savedWidths(sheet.table);
    const header = sheet.table.firstChild;
    let measured = this.auto && this.auto.id === sheet.id ? this.auto : null;
    if (!measured || measured.widths.length !== saved.length) {
      // Columns added at the table's end leave the ones before them as
      // they were drawn. Any other change in how many there are measures
      // them all again.
      const was = measured && measured.widths.length < saved.length && startsWith(header, measured.header) ? measured.widths : [];
      const none = saved.flatMap((width, col) => (width > 0 || col < was.length ? [] : [col]));
      const fit = fitted(view, sheet.pos, sheet.table, none);
      measured = { id: sheet.id, widths: saved.map((_, col) => (col < was.length ? was[col] : (fit.get(col) ?? 0))), header };
      this.auto = measured;
    } else measured.header = header;
    const auto = measured.widths;
    this.widths = saved.map((width, col) =>
      this.live?.col === col ? this.live.width : width > 0 ? Math.round(width * SHEET_SCALE) : auto[col] || 120,
    );
    const map = TableMap.get(sheet.table);
    const on = spareOf(view.state);
    const here = on && on.table === sheet.pos ? on : null;
    this.spare = {
      rows: Math.max(this.fill.rows, here ? here.row - map.height + 1 : 0),
      cols: Math.max(this.fill.cols, here ? here.col - map.width + 1 : 0),
    };
    const block = view.nodeDOM(sheet.pos);
    this.draw(block instanceof HTMLElement ? block : null);
    this.drawSpare(map.height, here);
  }

  /** The columns' widths, written on the table's block, and the strip's
   *  pieces put over their columns. After the table's columns comes one
   *  more: the room its spare columns take. */
  private draw(block: HTMLElement | null) {
    if (!this.host) return;
    const spare = `calc(${this.spare.cols} * var(--dk-sheet-spare))`;
    const template = [...this.widths.map((width) => `${width}px`), spare].join(" ");
    if (template === this.drawn && block === this.block) return;
    if (block !== this.block) this.undraw();
    this.drawn = template;
    this.block = block;
    const total = this.widths.reduce((sum, width) => sum + width, 0);
    const width = `calc(${total}px + ${spare})`;
    if (block) {
      // The note's own list of widths stands aside while the sheet's is here.
      drawingOf(block)?.stand(true);
      block.style.gridTemplateColumns = template;
      block.style.width = width;
    }
    this.under.style.gridTemplateColumns = template;
    this.under.style.width = width;
    this.stripMore.style.left = `calc(var(--dk-sheet-gutter) + ${total}px)`;
    this.stripMore.style.width = spare;
    while (this.unders.length > this.widths.length) this.unders.pop()?.remove();
    while (this.unders.length < this.widths.length) {
      const strip = div("sheet-spare-column");
      this.under.insertBefore(strip, this.underMore);
      this.unders.push(strip);
    }
    while (this.pieces.length > this.widths.length) this.pieces.pop()?.column.remove();
    while (this.pieces.length < this.widths.length) {
      const col = this.pieces.length;
      const column = div("sheet-column");
      const el = button("sheet-piece", "Column menu");
      el.innerHTML = DOTS;
      const edge = div("sheet-edge");
      edge.addEventListener("pointerdown", (event) => this.resize(col, event));
      edge.addEventListener("dblclick", () => fitSheetColumns(this.view, [col]));
      column.append(el, edge);
      // Before the spare columns' part: the first column's piece, which
      // stays in view with a frozen column, is found by being the strip's
      // first (styles/sheet.css).
      this.strip.insertBefore(column, this.stripMore);
      this.pieces.push({ grip: this.grip(el, "column"), column, edge });
    }
    let left = 0;
    this.pieces.forEach(({ column }, col) => {
      // Placed along the strip. The first column's piece is where it
      // stays when its column is frozen (styles/sheet.css).
      column.style.left = `calc(var(--dk-sheet-gutter) + ${left}px)`;
      column.style.width = `${this.widths[col]}px`;
      left += this.widths[col];
    });
  }

  /** The rows under the table, their numbers, and the outline of the spare
   *  cell selected where it is one of theirs. `height`: the table's rows. */
  private drawSpare(height: number, on: { row: number; col: number } | null) {
    const { rows } = this.spare;
    // The table keeps the room under its rows (styles/sheet.css takes it
    // by name down to them, as the widths), and the frame's box lies over
    // exactly that.
    const room = `calc(${rows} * var(--dk-sheet-row))`;
    if (room !== this.room) {
      this.room = room;
      this.block?.style.setProperty("grid-template-rows", room);
      this.under.style.height = room;
      this.under.style.marginTop = `calc(-1 * ${room})`;
    }
    const numbers = this.spareNumbers;
    while (numbers.childElementCount > rows) numbers.lastElementChild?.remove();
    while (numbers.childElementCount < rows) numbers.append(div("sheet-spare-number"));
    // A spare row's number is the one its row would have.
    for (let i = 0; i < rows; i++) {
      const number = numbers.children[i];
      const label = String(height + i);
      if (number.textContent !== label) number.textContent = label;
      number.classList.toggle("is-on", !!on && on.row === height + i);
    }
    const outline = this.spareOn;
    if (!on || on.row < height) {
      outline.remove();
      return;
    }
    const width = this.widths.length;
    const strip = on.col < width ? this.unders[on.col] : this.underMore;
    if (outline.parentElement !== strip) strip.append(outline);
    outline.style.top = `calc(${on.row - height} * var(--dk-sheet-row))`;
    outline.style.left = on.col < width ? "0" : `calc(${on.col - width} * var(--dk-sheet-spare))`;
    outline.style.width = on.col < width ? "100%" : "var(--dk-sheet-spare)";
  }

  /** The spare cells as they are drawn, for whoever selects one or scrolls
   *  to one (tableSpare.ts); null while no sheet is shown. What is asked of
   *  it is read from the page when it is asked. */
  private grid(): SpareGrid | null {
    const sheet = sheetOf(this.view.state);
    const block = this.block;
    if (!sheet || !block || !this.host) return null;
    const map = TableMap.get(sheet.table);
    const { rows, cols } = this.spare;
    const total = this.widths.reduce((sum, width) => sum + width, 0);
    const body = () => block.querySelector<HTMLTableSectionElement>("table > tbody");
    return {
      rows,
      cols,
      at: (x, y, target) => {
        if (!(target instanceof Element)) return null;
        const more = this.underMore.getBoundingClientRect();
        const wide = more.width / cols;
        let row: number;
        let col: number;
        if (this.under.contains(target)) {
          const box = this.under.getBoundingClientRect();
          row = map.height + Math.floor((y - box.top) / (box.height / rows));
          // The strip the pointer is on says which column: a frozen first
          // one's stays in view over the others.
          const strip = this.unders.findIndex((el) => el.contains(target));
          col = strip >= 0 ? strip : map.width + Math.floor((x - more.left) / wide);
        } else if (target instanceof HTMLTableRowElement && block.contains(target)) {
          // A row itself, not a cell of it: the stretch it draws past its
          // last cell.
          row = Array.prototype.indexOf.call(target.parentElement?.children ?? [], target);
          col = map.width + Math.floor((x - target.getBoundingClientRect().left - total) / wide);
        } else return null;
        const inGrid = row >= 0 && col >= 0 && row < map.height + rows && col < map.width + cols;
        return inGrid && (row >= map.height || col >= map.width) ? { row, col } : null;
      },
      box: ({ row, col }) => {
        const more = this.underMore.getBoundingClientRect();
        const wide = more.width / cols;
        const across =
          col < map.width
            ? this.unders[col]?.getBoundingClientRect()
            : { left: more.left + (col - map.width) * wide, right: more.left + (col - map.width + 1) * wide };
        const box = this.under.getBoundingClientRect();
        const tall = box.height / rows;
        const down =
          row < map.height
            ? body()?.children[row]?.getBoundingClientRect()
            : { top: box.top + (row - map.height) * tall, bottom: box.top + (row - map.height + 1) * tall };
        return across && down ? { top: down.top, bottom: down.bottom, left: across.left, right: across.right } : null;
      },
    };
  }

  /** The table's block as the note draws it: its own widths again. */
  private undraw() {
    this.block?.style.removeProperty("grid-template-columns");
    this.block?.style.removeProperty("grid-template-rows");
    this.block?.style.removeProperty("width");
    drawingOf(this.block)?.stand(false);
    this.block = null;
    this.drawn = "";
    this.room = "";
  }

  private sized() {
    const scroller = this.scroller;
    const host = this.host;
    if (!scroller || !host) return;
    const { width, height } = portOf(scroller);
    this.more.style.setProperty("--dk-sheet-port-width", `${width}px`);
    this.more.style.setProperty("--dk-sheet-port-height", `${height}px`);
    // Spare rows and columns enough to fill the pane with the table's last
    // row at its top, or its last column at its left. How big a row and a
    // spare column are is the page's to say (styles/sheet.css).
    const style = getComputedStyle(host);
    const row = parseFloat(style.getPropertyValue("--dk-sheet-row"));
    const column = parseFloat(style.getPropertyValue("--dk-sheet-spare"));
    const fill = {
      rows: Math.max(SPARE_ROWS, row > 0 ? Math.ceil(height / row) : 0),
      cols: Math.max(SPARE_COLUMNS, column > 0 ? Math.ceil(width / column) : 0),
    };
    if (fill.rows !== this.fill.rows || fill.cols !== this.fill.cols) {
      this.fill = fill;
      this.sync(this.view);
    }
    this.onScroll();
  }

  /** What is read from the page, once it is laid out: how tall the header
   *  row is, which rows are in view, and what of the frame is selected. */
  place() {
    const view = this.view;
    const sheet = sheetOf(view.state);
    const host = this.host;
    const scroller = this.scroller;
    const block = sheet ? view.nodeDOM(sheet.pos) : null;
    const body = block instanceof HTMLElement ? block.querySelector<HTMLTableSectionElement>("table > tbody") : null;
    if (!sheet || !host || !scroller || !body || body.children.length === 0) return;
    const rows = body.children;
    const head = rows[0].getBoundingClientRect().height;

    // The rows in view: the first whose bottom is under the strip, and
    // under the header row where that is frozen, to the last whose top is
    // above the scroller's bottom.
    const frozen = sheet.frozen;
    const least = frozen.header ? 1 : 0;
    const port = portOf(scroller);
    const top = port.top + this.strip.offsetHeight + (frozen.header ? head : 0);
    const bottom = port.top + port.height;
    let low = least;
    let high = rows.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (rows[mid].getBoundingClientRect().bottom > top) high = mid;
      else low = mid + 1;
    }
    const first = low;
    let last = first;
    while (last < rows.length && rows[last].getBoundingClientRect().top < bottom) last++;

    // Everything else that is read from the page is read here, before
    // anything is written to it: a write between two reads would have the
    // page laid out again for each.
    const from = Math.max(least, first - ROWS_AHEAD);
    const to = Math.min(rows.length, last + ROWS_AHEAD);
    const origin = this.rail.getBoundingClientRect().top;
    const boxes: { top: number; height: number }[] = [];
    for (let index = from; index < to; index++) {
      const at = rows[index].getBoundingClientRect();
      boxes.push({ top: at.top - origin, height: at.height });
    }
    // The table's own rows: where they end, the spare ones begin.
    const height = this.under.getBoundingClientRect().top - body.getBoundingClientRect().top;
    // The cell that shows all it holds lies over the rows under it, and
    // would lie over their first cells too where it is scrolled under a
    // frozen first column: it is cut off at that column's edge.
    const open = sheet.wrap ? null : body.querySelector<HTMLElement>(".dk-sheet-open");
    const fixed = rows[0].firstElementChild?.getBoundingClientRect().right ?? 0;
    const under =
      frozen.column && open && open.parentElement?.firstElementChild !== open ? fixed - open.getBoundingClientRect().left : 0;
    const tall = !!open && open.offsetHeight > (open.parentElement?.offsetHeight ?? 0) + 1;
    // Columns of the table lie past the pane's right edge: the spare ones
    // always do, and say nothing.
    const end = (block as HTMLElement).getBoundingClientRect().left + this.widths.reduce((sum, width) => sum + width, 0);
    const scrolled = {
      down: scroller.scrollTop > 0,
      right: scroller.scrollLeft > 0,
      more: end > port.left + port.width + 1,
    };

    if (head !== this.head) {
      this.head = head;
      this.strip.style.setProperty("--dk-sheet-head", `${head}px`);
    }
    host.classList.toggle("is-scrolled-down", scrolled.down);
    host.classList.toggle("is-scrolled-right", scrolled.right);
    host.classList.toggle("has-more-right", scrolled.more);
    // It is lifted off the rows it lies over, when it lies over any.
    host.classList.toggle("has-tall-cell", tall);

    // The numbers of the rows in view, and a few more each way for the
    // next scroll.
    const lines = selectedLines(view.state);
    const here = lines && lines.start === sheet.start ? lines : null;
    const cells = view.state.selection instanceof CellSelection ? view.state.selection : null;
    const whole = { row: !!cells && cells.isRowSelection(), column: !!cells && cells.isColSelection() };
    // A spare cell selected is in the row or under the column it would be
    // in: that one's grip says so.
    const spare = spareOf(view.state);
    for (const [index, number] of this.numbers) {
      if (index >= from && index < to) continue;
      number.el.remove();
      this.numbers.delete(index);
    }
    for (let index = from; index < to; index++) {
      let number = this.numbers.get(index);
      if (!number) {
        // The header row's has no number: rows are counted from under it.
        const el = button("sheet-number", index === 0 ? "Header row menu" : "Row menu");
        if (index > 0) el.textContent = String(index);
        this.rail.append(el);
        number = this.grip(el, "row");
        this.numbers.set(index, number);
      }
      number.line = { pos: sheet.pos, index };
      const at = boxes[index - from];
      number.el.style.top = `${at.top}px`;
      number.el.style.height = `${at.height}px`;
      const on = (!!here && here.top <= index && index < here.bottom) || spare?.row === index;
      number.el.classList.toggle("is-on", on);
      number.el.classList.toggle("is-selected", on && whole.row && !whole.column);
    }
    this.pieces.forEach(({ grip }, index) => {
      grip.line = { pos: sheet.pos, index };
      const on = (!!here && here.left <= index && index < here.right) || spare?.col === index;
      grip.el.classList.toggle("is-on", on);
      grip.el.classList.toggle("is-selected", on && whole.column && !whole.row);
    });
    this.corner.classList.toggle("is-selected", !!here && whole.row && whole.column);
    this.rail.style.height = `${height}px`;

    // Which rows a selection too big to mark whole is marked in: moved on
    // when the view comes near the end of them. The editor hears that and
    // how far the open cell is under a frozen first column, to the tenth
    // of a pixel: the cell is cut off there.
    let near = this.near;
    if (!near || first - near.from < Math.min(ROWS_MARGIN, first) || near.to - last < Math.min(ROWS_MARGIN, rows.length - last)) {
      near = this.near = { from: Math.max(0, first - ROWS_MARKED), to: Math.min(rows.length, last + ROWS_MARKED) };
    }
    setMeasured(view, { near, under: under > 0 ? Math.round(under * 10) / 10 : 0 });
  }

  private near: { from: number; to: number } | null = null;

  private onScroll = () => {
    if (this.scrolled) return;
    this.scrolled = requestAnimationFrame(() => {
      this.scrolled = 0;
      this.place();
    });
  };

  private leave() {
    if (!this.host) return;
    if (this.scroller) scrollOf(this.scroller).removeEventListener("scroll", this.onScroll);
    this.unwatch?.();
    this.unwatch = null;
    this.more.remove();
    this.strip.remove();
    this.gutter.remove();
    this.under.remove();
    this.spareOn.remove();
    this.undraw();
    this.strip.style.removeProperty("--dk-sheet-head");
    this.more.style.removeProperty("--dk-sheet-port-width");
    this.more.style.removeProperty("--dk-sheet-port-height");
    this.host.classList.remove(
      "is-sheet",
      "is-scrolled-down",
      "is-scrolled-right",
      "has-more-right",
      "has-tall-cell",
      "has-frozen-header",
      "has-frozen-column",
      "is-resizing-column",
    );
    for (const number of this.numbers.values()) number.el.remove();
    this.numbers.clear();
    this.host = null;
    this.scroller = null;
    this.shown = null;
    this.auto = null;
    this.near = null;
    this.live = null;
    this.drawn = "";
    this.head = 0;
  }

  /* ---------- What the frame does ---------- */

  private selectAll() {
    const view = this.view;
    const sheet = sheetOf(view.state);
    if (!sheet) return;
    const map = TableMap.get(sheet.table);
    const selection = CellSelection.create(view.state.doc, sheet.start + map.map[0], sheet.start + map.map[map.map.length - 1]);
    // The keys first: focusing lays the page out, and before the cells are
    // marked there is nothing new to lay out.
    focusSheet(view);
    view.dispatch(view.state.tr.setSelection(selection));
  }

  private resize(col: number, down: PointerEvent) {
    if (down.button !== 0) return;
    down.preventDefault();
    const start = this.widths[col];
    const edge = this.pieces[col]?.edge;
    edge?.classList.add("is-dragged");
    this.host?.classList.add("is-resizing-column");
    const move = (event: PointerEvent) => {
      this.live = { col, width: Math.max(DRAG_MIN, Math.round(start + event.clientX - down.clientX)) };
      this.sync(this.view);
    };
    const done = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      this.host?.classList.remove("is-resizing-column");
      edge?.classList.remove("is-dragged");
      const live = this.live;
      this.live = null;
      if (keep && live && live.width !== start) setSheetWidths(new Map([[col, live.width]]))(this.view.state, this.view.dispatch);
      this.sync(this.view);
      this.place();
    };
    const up = () => done(true);
    const cancel = () => done(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }
}
