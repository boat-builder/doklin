// A table's grips, its bars and what asks for its menus: the Mac's editor
// and the browser's.
//
// A grip sits on the top edge of a column and on the left edge of a row. A
// click selects the line, a click on a selected line or a right-click asks
// for its menu, and a drag takes it somewhere else. Two pairs can show at
// once: one for the cell the caret is in, so nothing depends on a pointer
// hovering, and one for the cell under the pointer. A bar along the table's
// right edge adds a column, one along its bottom edge a row. A right-click
// in a cell asks for the cell's menu, and a button at the table's top right
// corner opens it as a sheet: its picture and its name say where the sheet
// will be, a tab of its own or the note's place (`sheetOffer`).
//
// A table shown as a sheet (tableSheet.ts) has its grips always there: the
// row numbers and the strip across its top, which tableSheetFrame.ts makes
// and this wires as it wires its own. The grips that come and go are the
// note's, and so are the bars: a sheet's table is made longer or wider by
// typing in the spare cells past it (tableSpare.ts). A right-click on one
// of those selects it and asks for its menu, where a pointer does the
// asking: there is one thing to do there, Paste.
//
// All of it lies OVER the editor, in a layer beside ProseMirror's element,
// placed from where the cells are on screen. Nothing is inside the table
// (tableCells.ts's node view holds the rows alone), so ProseMirror never
// reads a grip as content, a press on one never moves the caret, and a
// table that scrolls sideways cannot cut one off. The cost is that the
// layer is placed again whenever a cell may have moved: the state changed,
// the pointer reached another cell, a table scrolled or changed size.
//
// Under a finger (the iPhone's editor) the same grips have a finger's
// manners: one press of a grip selects its line and asks for its menu, a
// grip is dragged from further before it is a drag, the pointer's own pair
// never shows, and there is no bar at the table's right edge (the bar over
// the keyboard adds a column). A menu there is a panel that stays while
// what it holds is done, one thing after another: a change to the note
// does not put it away, the selection leaving the table does, and so does
// the note taking the keys again. While it is up the grips stay, though
// the note has not the keys.
//
// The menus are the host's to draw (TableMenu.tsx). This asks for one with
// a TABLE_MENU_EVENT on the editor's element (its detail says which, and
// where), and with a null detail says an open one has been overtaken: the
// document changed under it, or a key was pressed. The host says in turn
// when it has closed one itself (`tableMenuClosed`): an entry was run, or
// there was a press elsewhere.

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { CellSelection, TableMap, cellAround } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { keys } from "./keys";
import { TABLE_SCROLLER } from "./tableCells";
import { appendColumn, appendRow, cellPosition, moveLine, selectedLines, typingCell } from "./tableCommands";
import { focusSheet, sheetHost, sheetOf, sheetOffer, sheetShown, tableAt } from "./tableSheet";
import { SheetFrame } from "./tableSheetFrame";
import { gridSelection, spareGrid } from "./tableSpare";

export const TABLE_MENU_EVENT = "dk-table-menu";
const MENU_CLOSED_EVENT = "dk-table-menu-closed";

/** A menu asked for: a column's or a row's under its grip, or a cell's
 *  where it was right-clicked, one of a sheet's spare cells too. The point
 *  is the window's. */
export type TableMenuAsk = { kind: "row" | "column" | "cell" | "spare"; x: number; y: number };

/** The host's word that it closed the menu it was asked for. */
export const tableMenuClosed = (view: EditorView): void => void view.dom.dispatchEvent(new Event(MENU_CLOSED_EVENT));

type Axis = "row" | "column";
/** A row or a column of the table at `pos`. */
type Line = { pos: number; index: number };
type Cell = { pos: number; row: number; col: number };
type Grip = { el: HTMLButtonElement; axis: Axis; line: Line | null };
type Drag = { axis: Axis; line: Line; to: number };

// Between a table's edge and the bar beside it.
const GAP = 6;
// How far outside a table the pointer still counts as over it: as far as
// what stands there, so reaching it does not put it away. Past the right
// and the bottom edges a bar (`GAP` and its 16px); past the left and the
// top edges half a grip. Further out on the left is the block handle's,
// beside the table (blockHandle.ts): the pointer there is on the handle,
// and the table's own grips go.
const REACH = { before: 10, after: 28 };
// How far a pressed grip is moved before it is a drag: by a pointer, and by
// a finger, which is never still.
const DRAG_PX = 4;
const DRAG_PX_TOUCH = 10;

const DOTS: Record<Axis, string> = {
  column:
    '<svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true"><path d="M2 2h.01M6 2h.01M10 2h.01M2 6h.01M6 6h.01M10 6h.01"/></svg>',
  row: '<svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true"><path d="M2 2h.01M6 2h.01M2 6h.01M6 6h.01M2 10h.01M6 10h.01"/></svg>',
};
const PLUS = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1v8M1 5h8"/></svg>';
// A sheet that takes the note's place: corners pulled apart. One that is a
// tab of its own: an arrow out of a box.
const OPEN = {
  here: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M8.5 2H12v3.5M5.5 12H2V8.5M12 2L8 6M2 12l4-4"/></svg>',
  tab: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M6 3H3.5A1.5 1.5 0 0 0 2 4.5v6A1.5 1.5 0 0 0 3.5 12h6a1.5 1.5 0 0 0 1.5-1.5V8M8.5 2H12v3.5M12 2 6.5 7.5"/></svg>',
};
// Between a table's corner and the button that opens it as a sheet.
const INSET = 5;

function button(className: string, label: string, icon: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.tabIndex = -1;
  el.className = className;
  el.setAttribute("aria-label", label);
  el.innerHTML = icon;
  el.hidden = true;
  // A press here is never the editor's: the caret and the focus stay.
  el.addEventListener("mousedown", (event) => event.preventDefault());
  return el;
}

/** Which of `edges` a point is nearest to. */
function nearest(edges: number[], at: number): number {
  let best = 0;
  for (let i = 1; i < edges.length; i++) if (Math.abs(edges[i] - at) < Math.abs(edges[best] - at)) best = i;
  return best;
}

class TableTools {
  private layer = document.createElement("div");
  // The caret's two first: where one of them and the pointer's would be the
  // same grip, the caret's is the one that shows.
  private grips: Grip[] = [
    { el: button("table-grip is-column", "Column menu", DOTS.column), axis: "column", line: null },
    { el: button("table-grip is-row", "Row menu", DOTS.row), axis: "row", line: null },
    { el: button("table-grip is-column", "Column menu", DOTS.column), axis: "column", line: null },
    { el: button("table-grip is-row", "Row menu", DOTS.row), axis: "row", line: null },
  ];
  private addColumn = button("table-add is-column", "Add column", PLUS);
  private addRow = button("table-add is-row", "Add row", PLUS);
  private open: HTMLButtonElement;
  private dropLine = document.createElement("div");
  /** A sheet's row numbers and strip, while one is shown. */
  private sheet: SheetFrame;
  /** The table the bars are beside, as its position. */
  private barTable = -1;
  /** The table the button that opens a sheet is on. */
  private openTable = -1;
  private hover: HTMLTableCellElement | null = null;
  private drag: Drag | null = null;
  private menuOpen = false;
  /** The grip the open menu is under; null for a cell's menu. */
  private menuGrip: Grip | null = null;
  /** The last menu the host closed: the grip it was under, and when. */
  private closed: { grip: Grip | null; at: number } | null = null;
  private frame = 0;
  private host: HTMLElement | null = null;
  private watched: Element[] = [];
  private sizes = new ResizeObserver(() => this.schedule());

  constructor(
    private view: EditorView,
    /** Under a finger. */
    private touch: boolean,
  ) {
    this.layer.className = touch ? "table-tools is-touch" : "table-tools";
    this.dropLine.className = "table-drop";
    this.dropLine.hidden = true;
    for (const grip of this.grips) this.layer.append(this.wire(grip).el);
    this.addColumn.addEventListener("click", () => this.run(appendColumn(this.barTable)));
    this.addRow.addEventListener("click", () => this.run(appendRow(this.barTable)));
    const offer = sheetOffer(view.state);
    this.open = button("table-open", offer.name, OPEN[offer.opens]);
    this.open.title = `${offer.name} (${keys("⌥⌘↩")})`;
    this.open.addEventListener("click", () => this.openSheet());
    this.layer.append(this.addColumn, this.addRow, this.open, this.dropLine);
    this.sheet = new SheetFrame(
      view,
      (el, axis) => this.wire({ el, axis, line: null }),
      (event) => void this.spareMenu(event),
    );
    view.dom.addEventListener(MENU_CLOSED_EVENT, this.onMenuClosed);
    this.sizes.observe(view.dom);
    this.sheet.sync(view);
    this.schedule();
  }

  /** A button made a grip: pressed, dragged and right-clicked as one. */
  private wire(grip: Grip): Grip {
    grip.el.addEventListener("pointerdown", (event) => this.press(grip, event));
    grip.el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (!grip.line || !this.view.editable) return;
      if (!this.selects(grip.axis, grip.line)) this.select(grip.axis, grip.line, false);
      this.menuFor(grip);
    });
    return grip;
  }

  update(view: EditorView, prevDoc: unknown) {
    this.view = view;
    // A menu is about the note as it was; a finger's panel is about the
    // selection, and stays for as long as that is in a table. Neither
    // outlasts the note being its reader's to change.
    const overtaken = this.touch ? !selectedLines(view.state) : prevDoc !== view.state.doc;
    if (this.menuOpen && (overtaken || !view.editable)) this.ask(null);
    // A sheet's columns have their widths before the change is painted.
    this.sheet.sync(view);
    this.schedule();
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.view.dom.removeEventListener(MENU_CLOSED_EVENT, this.onMenuClosed);
    this.sizes.disconnect();
    this.sheet.destroy();
    this.leaveHost();
    this.layer.remove();
  }

  /** The table the button is on, asked for as a sheet. */
  private openSheet() {
    const state = this.view.state;
    const asked = tableAt(state, this.openTable);
    const open = sheetHost(state)?.open();
    if (asked && open) open(asked.table, asked.heading);
  }

  /* ---------- Menus ---------- */

  private ask(detail: TableMenuAsk | null, grip: Grip | null = null) {
    this.menuOpen = detail !== null;
    this.menuGrip = grip;
    this.view.dom.dispatchEvent(new CustomEvent<TableMenuAsk | null>(TABLE_MENU_EVENT, { detail }));
  }

  private onMenuClosed = () => {
    this.closed = { grip: this.menuGrip, at: performance.now() };
    this.menuOpen = false;
    this.menuGrip = null;
    // A finger's grips were there for the panel.
    if (this.touch) this.schedule();
  };

  private menuFor(grip: Grip) {
    const at = grip.el.getBoundingClientRect();
    this.ask(
      grip.axis === "column" ? { kind: "column", x: at.left, y: at.bottom + GAP } : { kind: "row", x: at.right + GAP, y: at.top },
      grip,
    );
  }

  /** A key while a menu is open puts it away: Esc and nothing more, any
   *  other key and then what the key does. */
  key(event: KeyboardEvent): boolean {
    if (!this.menuOpen || ["Shift", "Meta", "Control", "Alt"].includes(event.key)) return false;
    this.ask(null);
    if (event.key !== "Escape") return false;
    event.preventDefault();
    return true;
  }

  /** A right-click in a cell: its menu, on the selection the cell is part
   *  of, or on the cell alone. Asked before ProseMirror has read what the
   *  click did to the browser's selection (WebKit selects the word under
   *  it), so "part of" is judged by what was selected before. */
  cellMenu(event: MouseEvent): boolean {
    const view = this.view;
    const cell = view.editable && event.target instanceof Element ? this.cellOf(event.target.closest("td, th")) : null;
    if (!cell) return this.spareMenu(event);
    const state = view.state;
    const $cell = state.doc.resolve(cellPosition(state.doc, cell.pos + 1, cell.row, cell.col));
    const lines = selectedLines(state);
    const part =
      state.selection instanceof CellSelection
        ? !!lines &&
          lines.start === cell.pos + 1 &&
          lines.top <= cell.row &&
          cell.row < lines.bottom &&
          lines.left <= cell.col &&
          cell.col < lines.right
        : typingCell(state.selection)?.pos === $cell.pos;
    if (!part) view.dispatch(state.tr.setSelection(new CellSelection($cell)));
    event.preventDefault();
    focusSheet(view);
    this.ask({ kind: "cell", x: event.clientX, y: event.clientY });
    return true;
  }

  /** A right-click on a spare cell of the sheet shown: the cell selected,
   *  and its menu. The frame asks too, for the spare rows it draws outside
   *  the editor. Under a finger there is no such menu, and where the note
   *  cannot be changed there are no spare cells to select. */
  spareMenu(event: MouseEvent): boolean {
    const view = this.view;
    const sheet = this.touch ? null : sheetOf(view.state);
    const cell = sheet ? spareGrid(view)?.at(event.clientX, event.clientY, event.target) : null;
    const next = sheet && cell ? gridSelection(view.state.doc, sheet.pos, cell) : null;
    if (!next) return false;
    event.preventDefault();
    if (!next.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(next));
    focusSheet(view);
    this.ask({ kind: "spare", x: event.clientX, y: event.clientY });
    return true;
  }

  /* ---------- Grips: select, menu, drag ---------- */

  private run(command: ReturnType<typeof appendRow>, keys = true) {
    command(this.view.state, this.view.dispatch);
    if (keys) this.view.focus();
  }

  /** Whether a line is one of whole rows or whole columns now selected. */
  private selects(axis: Axis, line: Line): boolean {
    const state = this.view.state;
    const selection = state.selection;
    const lines = selection instanceof CellSelection ? selectedLines(state) : null;
    if (!(selection instanceof CellSelection) || !lines || lines.start !== line.pos + 1) return false;
    return axis === "row"
      ? selection.isRowSelection() && lines.top <= line.index && line.index < lines.bottom
      : selection.isColSelection() && lines.left <= line.index && line.index < lines.right;
  }

  /** Selects a line; with `extend`, every line from the one the selection
   *  started in to it. */
  private select(axis: Axis, line: Line, extend: boolean) {
    const { state } = this.view;
    const start = line.pos + 1;
    const lines = extend ? selectedLines(state) : null;
    const from = lines && lines.start === start ? (axis === "row" ? lines.row : lines.col) : line.index;
    const $at = (index: number) =>
      state.doc.resolve(cellPosition(state.doc, start, axis === "row" ? index : 0, axis === "row" ? 0 : index));
    const selection =
      axis === "row" ? CellSelection.rowSelection($at(from), $at(line.index)) : CellSelection.colSelection($at(from), $at(line.index));
    this.view.dispatch(state.tr.setSelection(selection));
    // A finger on a grip never brings the keyboard up.
    if (!this.touch || this.view.hasFocus()) focusSheet(this.view);
  }

  /** The note has the keys again: a finger's panel gives way to the
   *  keyboard. */
  focused() {
    if (this.touch && this.menuOpen) this.ask(null);
    this.schedule();
  }

  /** The menu of the cell the selection is in, asked for by something that
   *  is no press in the table (the iPhone's bar: More). False outside a
   *  table. */
  cellMenuHere(): boolean {
    if (!this.view.editable || !selectedLines(this.view.state)) return false;
    this.ask({ kind: "cell", x: 0, y: 0 });
    this.schedule();
    return true;
  }

  private press(grip: Grip, down: PointerEvent) {
    const line = grip.line;
    if (down.button !== 0 || !line) return;
    down.preventDefault();
    const axis = grip.axis;
    // A press on the grip an open menu is under is, to the host, a press
    // outside the menu: it has closed it by the time this runs. That press
    // is the one that puts the menu away, not one that asks for it again.
    const closedIt = !!this.closed && this.closed.grip === grip && this.closed.at >= down.timeStamp;
    // A view that cannot be changed selects with a grip, and that is all.
    const editable = this.view.editable;
    const moved = (event: PointerEvent) => {
      if (!this.drag) {
        // The header row stays where it is.
        if (!editable || (axis === "row" && line.index === 0)) return;
        const far = down.pointerType === "touch" ? DRAG_PX_TOUCH : DRAG_PX;
        if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < far) return;
        this.select(axis, line, false);
        this.drag = { axis, line, to: line.index };
        this.host?.classList.add("is-moving-line");
      }
      this.dragTo(this.drag, event);
    };
    const done = (drop: boolean) => {
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      const drag = this.drag;
      this.drag = null;
      this.dropLine.hidden = true;
      this.host?.classList.remove("is-moving-line");
      this.schedule();
      // A finger on a grip never brings the keyboard up.
      if (drag && drop) this.run(moveLine(line.pos, axis, line.index, drag.to), !this.touch);
      return drag !== null;
    };
    const up = (event: PointerEvent) => {
      if (done(true)) return;
      const selected = this.selects(axis, line);
      if (!selected) this.select(axis, line, event.shiftKey);
      if ((selected || this.touch) && !closedIt && editable) this.menuFor(grip);
    };
    const cancel = () => void done(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !this.drag) return;
      event.preventDefault();
      event.stopPropagation();
      done(false);
    };
    window.addEventListener("pointermove", moved);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
  }

  /** Where a dragged line would land, and the line that shows it. */
  private dragTo(drag: Drag, event: PointerEvent) {
    const frame = this.frameOf(drag.line.pos);
    if (!frame) return;
    const { body, table, origin } = frame;
    const column = drag.axis === "column";
    // The table ends where its cells do: a sheet's table runs on past them
    // (its spare columns, and the room under its rows for the spare ones).
    const cells = [...body.rows[0].cells].map((cell) => cell.getBoundingClientRect());
    const right = cells[cells.length - 1].right;
    const bottom = body.rows[body.rows.length - 1].getBoundingClientRect().bottom;
    const edges = column
      ? [...cells.map((cell) => cell.left), right]
      : [...[...body.rows].map((row) => row.getBoundingClientRect().top), bottom];
    // Nothing lands above the header row.
    const edge = Math.max(nearest(edges, column ? event.clientX : event.clientY), column ? 0 : 1);
    drag.to = edge > drag.line.index ? edge - 1 : edge;
    this.dropLine.hidden = drag.to === drag.line.index;
    this.dropLine.className = `table-drop is-${drag.axis}`;
    Object.assign(
      this.dropLine.style,
      column
        ? { left: `${edges[edge] - origin.left}px`, top: `${table.top - origin.top}px`, width: "", height: `${bottom - table.top}px` }
        : { left: `${table.left - origin.left}px`, top: `${edges[edge] - origin.top}px`, width: `${right - table.left}px`, height: "" },
    );
  }

  /* ---------- The pointer ---------- */

  private onMove = (event: PointerEvent) => {
    // A button held is a drag of something: cells being selected, a column
    // being resized, a line being moved. The grips wait.
    if (event.buttons !== 0 || !(event.target instanceof Element) || this.layer.contains(event.target)) return;
    const cell = event.target.closest("td, th");
    let next: HTMLTableCellElement | null = null;
    if (cell instanceof HTMLTableCellElement && this.view.dom.contains(cell)) next = cell;
    else if (this.hover?.isConnected) {
      const at = (this.hover.closest("table") as HTMLTableElement).getBoundingClientRect();
      const near =
        event.clientX >= at.left - REACH.before &&
        event.clientX <= at.right + REACH.after &&
        event.clientY >= at.top - REACH.before &&
        event.clientY <= at.bottom + REACH.after;
      if (near) next = this.hover;
    }
    if (next === this.hover) return;
    this.hover = next;
    this.schedule();
  };

  private onLeave = () => {
    if (!this.hover) return;
    this.hover = null;
    this.schedule();
  };

  /* ---------- Placing ---------- */

  schedule = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
    });
  };

  /** The cell a table's element is, as the table's position and the cell's
   *  row and column. */
  private cellOf(el: Element | null): Cell | null {
    if (!el?.isConnected || !this.view.dom.contains(el)) return null;
    const $cell = cellAround(this.view.state.doc.resolve(this.view.posAtDOM(el, 0)));
    if (!$cell) return null;
    const at = TableMap.get($cell.node(-1)).findCell($cell.pos - $cell.start(-1));
    return { pos: $cell.before(-1), row: at.top, col: at.left };
  }

  /** A table on screen: its rows, where it is, how much of it its scroller
   *  shows, and where the layer's own corner is. */
  private frameOf(pos: number) {
    const block = this.view.nodeDOM(pos);
    const body = block instanceof HTMLElement ? block.querySelector<HTMLTableSectionElement>("table > tbody") : null;
    const scroller = body?.closest(`.${TABLE_SCROLLER}`);
    if (!body || !scroller || body.rows.length === 0) return null;
    return {
      body,
      element: body.parentElement as HTMLTableElement,
      table: (body.parentElement as HTMLTableElement).getBoundingClientRect(),
      shown: scroller.getBoundingClientRect(),
      origin: this.layer.getBoundingClientRect(),
    };
  }

  private place() {
    const view = this.view;
    const host = view.dom.parentElement;
    if (host !== this.host) {
      this.leaveHost();
      this.host = host;
      host?.append(this.layer);
      host?.addEventListener("pointermove", this.onMove);
      host?.addEventListener("pointerleave", this.onLeave);
      // A table scrolling sideways: scroll does not bubble, so it is caught
      // on the way down.
      host?.addEventListener("scroll", this.schedule, true);
    }
    const state = view.state;
    // A sheet's grips are its frame's, and always there.
    const inSheet = sheetShown(state);
    if (inSheet) this.sheet.place();
    // The caret's grips show while the caret does: the editor has the focus.
    // A finger's panel is up in the keyboard's place, and they stay.
    const lines = view.editable && (view.hasFocus() || (this.touch && this.menuOpen)) ? selectedLines(state) : null;
    const cells = state.selection instanceof CellSelection ? state.selection : null;
    const columns = !!cells && cells.isColSelection() && !cells.isRowSelection();
    const rows = !!cells && cells.isRowSelection() && !cells.isColSelection();
    const caret = lines ? lines.start - 1 : -1;
    // A line being dragged is the one thing going on: the pointer's own
    // pair waits.
    const over = this.drag ? null : this.cellOf(this.hover);
    const hover = view.editable ? over : null;

    // While typing, the caret's column and row; a column or a row selected
    // by its grip keeps that grip; other cells selected show none.
    const want: (Line | null)[] = [
      !inSheet && lines && (!cells || columns) ? { pos: caret, index: lines.col } : null,
      !inSheet && lines && (!cells || rows) ? { pos: caret, index: lines.row } : null,
    ];
    const same = (line: Line | null, pos: number, index: number) => !!line && line.pos === pos && line.index === index;
    want.push(!inSheet && hover && !same(want[0], hover.pos, hover.col) ? { pos: hover.pos, index: hover.col } : null);
    want.push(!inSheet && hover && !same(want[1], hover.pos, hover.row) ? { pos: hover.pos, index: hover.row } : null);

    const watched: Element[] = [];
    this.grips.forEach((grip, i) => {
      const line = want[i];
      const frame = line && this.frameOf(line.pos);
      grip.line = frame ? line : null;
      grip.el.hidden = true;
      if (!line || !frame) return;
      watched.push(frame.element);
      const { body, table, shown, origin } = frame;
      let x: number;
      let y: number;
      if (grip.axis === "column") {
        const at = body.rows[0].cells[line.index]?.getBoundingClientRect();
        if (!at) return;
        x = (at.left + at.right) / 2;
        y = table.top;
        // A column scrolled out of sight has no grip.
        if (x < shown.left || x > shown.right) return;
      } else {
        const at = body.rows[line.index]?.getBoundingClientRect();
        if (!at) return;
        x = Math.max(table.left, shown.left);
        y = (at.top + at.bottom) / 2;
      }
      grip.el.hidden = false;
      grip.el.classList.toggle("is-selected", this.selects(grip.axis, line));
      grip.el.style.left = `${x - origin.left}px`;
      grip.el.style.top = `${y - origin.top}px`;
    });

    // The bars are beside the table under the pointer; with no pointer on a
    // table, beside the one the caret is in. A sheet has none.
    this.barTable = inSheet ? -1 : hover ? hover.pos : caret;
    const frame = this.barTable < 0 ? null : this.frameOf(this.barTable);
    this.addColumn.hidden = this.addRow.hidden = true;
    if (frame) {
      watched.push(frame.element);
      const { table, shown, origin } = frame;
      // The column bar is at the table's end: it shows when the end does.
      if (!this.touch && table.right <= shown.right + 1) {
        this.addColumn.hidden = false;
        Object.assign(this.addColumn.style, {
          left: `${table.right + GAP - origin.left}px`,
          top: `${table.top - origin.top}px`,
          height: `${table.height}px`,
        });
      }
      const left = Math.max(table.left, shown.left);
      this.addRow.hidden = false;
      Object.assign(this.addRow.style, {
        left: `${left - origin.left}px`,
        top: `${table.bottom + GAP - origin.top}px`,
        width: `${Math.min(table.right, shown.right) - left}px`,
      });
    }

    // The button that opens a table as a sheet is on that table too, in
    // the corner of what its scroller shows, where the view opens sheets:
    // also one that cannot be changed.
    this.openTable = !inSheet && sheetHost(state)?.open() ? (over ? over.pos : caret) : -1;
    const opened = this.openTable < 0 ? null : this.openTable === this.barTable ? frame : this.frameOf(this.openTable);
    this.open.hidden = !opened;
    if (opened) {
      if (opened !== frame) watched.push(opened.element);
      const { table, shown, origin } = opened;
      Object.assign(this.open.style, {
        left: `${Math.min(table.right, shown.right) - INSET - this.open.offsetWidth - origin.left}px`,
        top: `${table.top + INSET - origin.top}px`,
      });
    }

    // A column dragged wider moves everything right of it, and no
    // transaction says so until the drag ends.
    if (watched.length !== this.watched.length || watched.some((el, i) => el !== this.watched[i])) {
      for (const el of this.watched) this.sizes.unobserve(el);
      for (const el of watched) this.sizes.observe(el);
      this.watched = watched;
    }
  }

  private leaveHost() {
    this.host?.removeEventListener("pointermove", this.onMove);
    this.host?.removeEventListener("pointerleave", this.onLeave);
    this.host?.removeEventListener("scroll", this.schedule, true);
  }
}

const made = new WeakMap<EditorView, TableTools>();

/** The menu of the cell the selection is in, asked of an editor's grips:
 *  false where it has none, or the selection is in no table. */
export const askCellMenu = (view: EditorView): boolean => made.get(view)?.cellMenuHere() ?? false;

/** The host's word that the note has the keys again, where no focus event
 *  need say so (the iPhone's keyboard asked back: the page may have had
 *  the focus all along). */
export const tableKeysBack = (view: EditorView): void => made.get(view)?.focused();

const grips = (touch: boolean) =>
  $prose(() => {
    let tools: TableTools | null = null;
    return new Plugin({
      key: new PluginKey("doklin-table-grips"),
      view: (view) => {
        const mine = (tools = new TableTools(view, touch));
        made.set(view, mine);
        return {
          update: (next, prev) => mine.update(next, prev.doc),
          destroy: () => {
            mine.destroy();
            made.delete(view);
            if (tools === mine) tools = null;
          },
        };
      },
      props: {
        handleDOMEvents: {
          keydown: (_view, event) => tools?.key(event) ?? false,
          contextmenu: (_view, event) => tools?.cellMenu(event) ?? false,
          focus: () => {
            tools?.focused();
            return false;
          },
          blur: () => {
            tools?.schedule();
            return false;
          },
        },
      },
    });
  });

/** A table's grips, for a pointer and for a finger. */
export const tableGrips = grips(false);
export const touchTableGrips = grips(true);
