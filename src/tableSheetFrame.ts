// A sheet's frame: the row numbers down the left, the strip across the top,
// the corner where they meet, and the widths its columns are drawn at.
//
// The numbers and the strip are the sheet's grips: what the two grips
// beside a caret are in the note, here always there, one for every row in
// view and one for every column. They are made here and do what a grip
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
// The widths are the frame's to say because rows are boxes of their own:
// every row takes its columns from one list of widths, which the frame
// writes on the table's block as that block's own `grid-template-columns`
// and the rows take by name (`inherit`, styles/sheet.css). A width saved
// for the note is drawn at the sheet's scale; a column with none is as
// wide as its cells need, measured once when the sheet is shown.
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
  savedWidths,
  setMeasured,
  setSheetWidths,
  sheetOf,
} from "./tableSheet";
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
  for (const [col, width] of widest) out.set(col, Math.min(FIT_MAX, Math.max(FIT_MIN, Math.ceil(width) + FIT_ROOM)));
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

/* ---------- The frame ---------- */

export class SheetFrame {
  private strip = div("sheet-strip");
  private corner = button("sheet-corner", "Select every cell");
  private gutter = div("sheet-gutter");
  private rail = div("sheet-rail");
  private more = div("sheet-more");
  private pieces: { grip: FrameGrip; column: HTMLDivElement; edge: HTMLDivElement }[] = [];
  private numbers = new Map<number, FrameGrip>();
  private host: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  /** The sheet the frame is drawn for. */
  private shown: string | null = null;
  /** What columns with no width of their own are drawn at, and for which
   *  sheet and how many columns that was measured. */
  private auto: { id: string; widths: number[] } | null = null;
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
  ) {
    this.corner.addEventListener("click", () => this.selectAll());
    this.strip.append(this.corner);
    this.gutter.append(this.rail);
    coveredBy(view, () => ({
      top: this.strip.offsetHeight + this.head,
      left: this.gutter.offsetWidth + (this.widths[0] ?? 0),
    }));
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
    const saved = savedWidths(sheet.table);
    if (!this.auto || this.auto.id !== sheet.id || this.auto.widths.length !== saved.length) {
      const none = saved.flatMap((width, col) => (width > 0 ? [] : [col]));
      const fit = fitted(view, sheet.pos, sheet.table, none);
      this.auto = { id: sheet.id, widths: saved.map((_, col) => fit.get(col) ?? 0) };
    }
    const auto = this.auto.widths;
    this.widths = saved.map((width, col) =>
      this.live?.col === col ? this.live.width : width > 0 ? Math.round(width * SHEET_SCALE) : auto[col] || 120,
    );
    const block = view.nodeDOM(sheet.pos);
    this.draw(block instanceof HTMLElement ? block : null);
  }

  /** The columns' widths, written on the table's block, and the strip's
   *  pieces put over their columns. */
  private draw(block: HTMLElement | null) {
    if (!this.host) return;
    const template = this.widths.map((width) => `${width}px`).join(" ");
    if (template === this.drawn && block === this.block) return;
    if (block !== this.block) this.undraw();
    this.drawn = template;
    this.block = block;
    const total = this.widths.reduce((sum, width) => sum + width, 0);
    if (block) {
      // The note's own list of widths stands aside while the sheet's is here.
      drawingOf(block)?.stand(true);
      block.style.gridTemplateColumns = template;
      block.style.width = `${total}px`;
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
      this.strip.append(column);
      this.pieces.push({ grip: this.grip(el, "column"), column, edge });
    }
    let left = 0;
    this.pieces.forEach(({ column }, col) => {
      // The first column's piece is stuck beside the row numbers, as its
      // cells are (styles/sheet.css); the others are placed along the strip.
      column.style.left = col === 0 ? "" : `calc(var(--dk-sheet-gutter) + ${left}px)`;
      column.style.width = `${this.widths[col]}px`;
      left += this.widths[col];
    });
  }

  /** The table's block as the note draws it: its own widths again. */
  private undraw() {
    this.block?.style.removeProperty("grid-template-columns");
    this.block?.style.removeProperty("width");
    drawingOf(this.block)?.stand(false);
    this.block = null;
    this.drawn = "";
  }

  private sized() {
    const scroller = this.scroller;
    if (!scroller || !this.host) return;
    const { width, height } = portOf(scroller);
    this.more.style.setProperty("--dk-sheet-port-width", `${width}px`);
    this.more.style.setProperty("--dk-sheet-port-height", `${height}px`);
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

    // The rows in view: the first whose bottom is under the header row, to
    // the last whose top is above the scroller's bottom.
    const port = portOf(scroller);
    const top = port.top + this.strip.offsetHeight + head;
    const bottom = port.top + port.height;
    let low = 1;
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
    const from = Math.max(1, first - ROWS_AHEAD);
    const to = Math.min(rows.length, last + ROWS_AHEAD);
    const origin = this.rail.getBoundingClientRect().top;
    const boxes: { top: number; height: number }[] = [];
    for (let index = from; index < to; index++) {
      const at = rows[index].getBoundingClientRect();
      boxes.push({ top: at.top - origin, height: at.height });
    }
    const height = body.getBoundingClientRect().height;
    // The cell that shows all it holds lies over the rows under it, and
    // would lie over their first cells too where it is scrolled under the
    // first column: it is cut off at that column's edge.
    const open = sheet.wrap ? null : body.querySelector<HTMLElement>(".dk-sheet-open");
    const fixed = rows[0].firstElementChild?.getBoundingClientRect().right ?? 0;
    const under = open && open.parentElement?.firstElementChild !== open ? fixed - open.getBoundingClientRect().left : 0;
    const tall = !!open && open.offsetHeight > (open.parentElement?.offsetHeight ?? 0) + 1;
    const scrolled = {
      down: scroller.scrollTop > 0,
      right: scroller.scrollLeft > 0,
      more: scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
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
    for (const [index, number] of this.numbers) {
      if (index >= from && index < to) continue;
      number.el.remove();
      this.numbers.delete(index);
    }
    for (let index = from; index < to; index++) {
      let number = this.numbers.get(index);
      if (!number) {
        const el = button("sheet-number", "Row menu");
        el.textContent = String(index);
        this.rail.append(el);
        number = this.grip(el, "row");
        this.numbers.set(index, number);
      }
      number.line = { pos: sheet.pos, index };
      const at = boxes[index - from];
      number.el.style.top = `${at.top}px`;
      number.el.style.height = `${at.height}px`;
      const on = !!here && here.top <= index && index < here.bottom;
      number.el.classList.toggle("is-on", on);
      number.el.classList.toggle("is-selected", on && whole.row && !whole.column);
    }
    this.pieces.forEach(({ grip }, index) => {
      grip.line = { pos: sheet.pos, index };
      const on = !!here && here.left <= index && index < here.right;
      grip.el.classList.toggle("is-on", on);
      grip.el.classList.toggle("is-selected", on && whole.column && !whole.row);
    });
    this.corner.classList.toggle("is-selected", !!here && whole.row && whole.column);
    this.rail.style.height = `${height}px`;

    // Which rows a selection too big to mark whole is marked in: moved on
    // when the view comes near the end of them. The editor hears that and
    // how far the open cell is under the first column, to the tenth of a
    // pixel: the cell is cut off there.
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
    this.undraw();
    this.strip.style.removeProperty("--dk-sheet-head");
    this.more.style.removeProperty("--dk-sheet-port-width");
    this.more.style.removeProperty("--dk-sheet-port-height");
    this.host.classList.remove("is-sheet", "is-scrolled-down", "is-scrolled-right", "has-more-right", "has-tall-cell", "is-resizing-column");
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
