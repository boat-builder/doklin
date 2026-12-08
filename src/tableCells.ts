// Typing in a table, and selecting its cells: the Mac's editor, the
// browser's and the iPhone's (src/ios-editor/).
//
// One rule holds all of it together: nothing typed, clicked or pasted in a
// cell changes the table's shape or the note around it. Rows and columns
// change through what is meant to change them: a handle, Tab or Return at
// the table's end, a paste of more cells than there are.
//
// A table is in one of two states. A caret or a text selection inside ONE
// cell is typing; a CellSelection is cells selected. A selection that would
// be neither (text running from one cell into another, or from the note
// into part of a table) is made one of them as soon as it appears, so what
// a key then does is never left to how ProseMirror fits a replace across
// cell borders, which is to merge and drop rows.
//
// Where each piece sits, and why there:
//
// - The table's node view (TableNodeView) holds the table and nothing
//   else, so a press in a cell is ProseMirror's: one click is a caret, and
//   prosemirror-tables' own handler does drag and Shift+click. The grips,
//   the bars and the menus lie over the editor: tableGrips.ts.
// - Keys while typing (Return, Tab, Cmd+A, Shift+Return, Esc) and the keys
//   for rows (insert, move, delete: tableCommands.ts does the work) are
//   entries in Milkdown's keymap, the LAST plugin, so the `@` list and the
//   slash menu have the keys first when they are open.
// - Keys while cells are selected, and the selections that are put right,
//   are a plugin put FIRST (as tableResize.ts does): ahead of
//   prosemirror-tables, whose arrow keys would otherwise drop the selection
//   to a caret.
//
// In a table shown as a sheet (tableSheet.ts) the same keys keep a
// spreadsheet's manners: a cell is left for the next one SELECTED, never
// with a caret in it, and no key leaves the sheet. Past the table's last
// row and its last column a sheet has spare cells (tableSpare.ts): the keys
// walk on to them, and none of them makes the table bigger but one that
// types.

import type { Ctx } from "@milkdown/kit/ctx";
import { editorStateOptionsCtx } from "@milkdown/kit/core";
import { hardbreakSchema } from "@milkdown/kit/preset/commonmark";
import { tableKeymap, tableSchema } from "@milkdown/kit/preset/gfm";
import { closeHistory } from "@milkdown/kit/prose/history";
import type { Node, ResolvedPos } from "@milkdown/kit/prose/model";
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type PluginSpec,
  type PluginView,
  type Transaction,
} from "@milkdown/kit/prose/state";
import {
  CellSelection,
  TableMap,
  cellAround,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  nextCell,
  selectedRect,
  selectionCell,
  tableEditingKey,
} from "@milkdown/kit/prose/tables";
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type ViewMutationRecord,
} from "@milkdown/kit/prose/view";
import { $shortcut, $view } from "@milkdown/kit/utils";
import { APPLE } from "./keys";
import { holdSelection, paneOf, shownIn } from "./panePlace";
import {
  cellPosition,
  deleteRows,
  frozenOf,
  grownRows,
  insertRow,
  isTableCommand,
  move,
  selectedLines,
  typingCell,
} from "./tableCommands";
import { rowsNear, sheetShown, toggleSheet } from "./tableSheet";
import { gridStep, grewToType, growToType, spareOf, type SpareCell } from "./tableSpare";
import { TableTints } from "./tableTints";

/* ---------- The node view ---------- */

/** What the frame is called on the page (styles/table.css): the block a
 *  table is, the room it has across the pane, the part that scrolls
 *  sideways, and the frame the table stands in there. The table is the one
 *  `table` in the scroller, since a cell holds no table. */
export const TABLE_BLOCK = "dk-table";
export const TABLE_ROOM = "dk-table-room";
export const TABLE_SCROLLER = "dk-table-scroller";
export const TABLE_FRAME = "dk-table-frame";

export class TableNodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  /** The table itself: `dom` is the block around its scroller. */
  table: HTMLTableElement;
  room: HTMLElement;
  scroller: HTMLElement;
  frame: HTMLElement;
  /** Its stripes and its columns' colours, said on the block. */
  private tints: TableTints;

  constructor(public node: Node) {
    this.dom = document.createElement("div");
    this.dom.className = TABLE_BLOCK;
    this.room = this.dom.appendChild(document.createElement("div"));
    this.room.className = TABLE_ROOM;
    this.scroller = this.room.appendChild(document.createElement("div"));
    this.scroller.className = TABLE_SCROLLER;
    this.frame = this.scroller.appendChild(document.createElement("div"));
    this.frame.className = TABLE_FRAME;
    this.table = this.frame.appendChild(document.createElement("table"));
    this.contentDOM = this.table.appendChild(document.createElement("tbody"));
    this.tints = new TableTints(this.dom);
    this.tints.show(node);
  }

  update(node: Node): boolean {
    if (node.type !== this.node.type) return false;
    if (node !== this.node) this.tints.show(node);
    this.node = node;
    return true;
  }

  destroy(): void {
    this.tints.destroy();
  }

  // What is not the rows is the view's own (the widths tableResize.ts sets
  // on the table and its columns): ProseMirror has nothing to read there.
  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return mutation.type !== "selection" && !this.contentDOM.contains(mutation.target);
  }
}

/** The table's node view where columns are not resized (the iPhone). */
export const tableView = $view(tableSchema.node, () => (node: Node) => new TableNodeView(node));

/** The cell the selection ends in, put in the middle of the pane, and
 *  brought into view along its table where the table scrolls sideways. For
 *  a table come back to from elsewhere (its sheet): the editor's own
 *  scrolling stops as soon as a cell's first line touches the pane's edge.
 *  False where the selection is in no cell. */
export function revealCell(view: EditorView): boolean {
  const selection = view.state.selection;
  const $cell = selection instanceof CellSelection ? selection.$headCell : typingCell(selection);
  const cell = $cell ? view.nodeDOM($cell.pos) : null;
  const pane = paneOf(view.dom);
  if (!(cell instanceof HTMLElement) || !pane) return false;
  const at = cell.getBoundingClientRect();
  const port = shownIn(pane);
  const along = cell.closest<HTMLElement>(`.${TABLE_SCROLLER}`);
  const box = along?.getBoundingClientRect();
  pane.scrollBy(0, at.top + at.height / 2 - (port.top + pane.clientHeight / 2));
  // Held there while the rows around it are drawn (panePlace.ts).
  holdSelection(view, pane);
  if (along && box) {
    const right = box.left + along.clientWidth;
    if (at.left < box.left) along.scrollBy(at.left - box.left, 0);
    else if (at.right > right) along.scrollBy(Math.min(at.right - right, at.left - box.left), 0);
  }
  return true;
}

/* ---------- Where a selection is ---------- */

type Around = { pos: number; node: Node };

function tableAround($pos: ResolvedPos): Around | null {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.spec.tableRole === "table") return { pos: $pos.before(d), node: $pos.node(d) };
  }
  return null;
}

/** A table at a position inside it: its map, and where its cells are. */
function tableAt(doc: Node, start: number) {
  const table = doc.nodeAt(start - 1);
  if (!table) throw new RangeError("no table at this position");
  const map = TableMap.get(table);
  return { table, map, tableStart: start, left: 0, top: 0, right: map.width, bottom: map.height };
}

/** The text of the cell at `pos`, selected. */
const textOf = (doc: Node, pos: number): TextSelection => {
  const cell = doc.nodeAt(pos);
  if (!cell) throw new RangeError("no cell at this position");
  return TextSelection.create(doc, pos + 2, pos + cell.nodeSize - 2);
};

/** Rows and columns added at a table's end until it has this many: one
 *  step, however many. */
export function growTable(tr: Transaction, start: number, rows: number, cols: number): void {
  const { table, map } = tableAt(tr.doc, start);
  if (map.height >= rows && map.width >= cols) return;
  tr.replaceWith(start, start + table.content.size, grownRows(tr.doc.type.schema, table, rows, cols));
}

/* ---------- Keys while typing in a cell ---------- */

/** Where a key that goes to another cell lands in it: in the note, on its
 *  text, selected so typing replaces it; in a sheet, on the cell. */
const landing = (state: EditorState, doc: Node, pos: number): Selection =>
  sheetShown(state) ? new CellSelection(doc.resolve(pos)) : textOf(doc, pos);

/** The cell after (or before) the last one of the selection, in reading
 *  order; null past the table's end. */
function cellBeside(state: EditorState, dir: 1 | -1): number | null {
  const $cell = selectionCell(state);
  const start = $cell.start(-1);
  const { map } = tableAt(state.doc, start);
  const at = map.map.indexOf($cell.pos - start) + dir;
  return at >= 0 && at < map.map.length ? start + map.map[at] : null;
}

/** The cell of a sheet's grid one step from a cell of its table: a cell of
 *  the table, or a spare one past its edge. Null in the note, past the
 *  grid, and where the sheet has no spare cells to step on to. */
function stepInSheet(view: EditorView | undefined, $cell: ResolvedPos, rows: number, cols: number): Selection | null {
  if (!view || !sheetShown(view.state)) return null;
  const start = $cell.start(-1);
  const { top, left } = TableMap.get($cell.node(-1)).findCell($cell.pos - start);
  return gridStep(view, start - 1, { row: top, col: left }, rows, cols);
}

// Return: the cell below; from the last row, a new row. A sheet has a spare
// cell under its last row, and the table is no longer for going there.
const cellBelow: Command = (state, dispatch, view) => {
  const $cell = typingCell(state.selection);
  if (!$cell) return false;
  if (dispatch) {
    const below = stepInSheet(view, $cell, 1, 0);
    if (below) dispatch(state.tr.setSelection(below).scrollIntoView());
    else {
      const start = $cell.start(-1);
      const { top, left } = TableMap.get($cell.node(-1)).findCell($cell.pos - start);
      const tr = state.tr;
      growTable(tr, start, top + 2, 0);
      tr.setSelection(landing(state, tr.doc, cellPosition(tr.doc, start, top + 1, left)));
      dispatch(closeHistory(tr).scrollIntoView());
    }
  }
  return true;
};

// Tab: the next cell; from the last one, a new row and its first cell (the
// stock answer there is the indent plugin's four spaces). In a sheet the
// row under the last one is a spare one, and its first cell is where Tab
// goes, with the table no longer for it.
export const cellAfter: Command = (state, dispatch, view) => {
  if (!isInTable(state)) return false;
  const start = selectionCell(state).start(-1);
  const rows = tableAt(state.doc, start).map.height;
  if (sheetShown(state)) {
    const next = cellBeside(state, 1);
    const cell = next !== null ? new CellSelection(state.doc.resolve(next)) : view ? gridStep(view, start - 1, { row: rows - 1, col: 0 }, 1, 0) : null;
    if (cell) {
      dispatch?.(state.tr.setSelection(cell).scrollIntoView());
      return true;
    }
  } else if (goToNextCell(1)(state, dispatch)) return true;
  if (dispatch) {
    const tr = state.tr;
    growTable(tr, start, rows + 1, 0);
    tr.setSelection(landing(state, tr.doc, cellPosition(tr.doc, start, rows, 0)));
    dispatch(closeHistory(tr).scrollIntoView());
  }
  return true;
};

// Shift+Tab: the cell before; in the first one it stays (the stock answer
// there is none, and the browser's is to leave the editor).
export const cellBefore: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (sheetShown(state)) {
    const before = cellBeside(state, -1);
    if (before !== null) dispatch?.(state.tr.setSelection(new CellSelection(state.doc.resolve(before))).scrollIntoView());
  } else goToNextCell(-1)(state, dispatch);
  return true;
};

// Shift+Return, Option+Return: a line break in the cell. Milkdown's own
// command is kept out of tables, and turns a second break into a new
// paragraph, which a cell cannot hold.
export const lineBreak =
  (ctx: Ctx): Command =>
  (state, dispatch) => {
    if (!typingCell(state.selection)) return false;
    dispatch?.(state.tr.replaceSelectionWith(hardbreakSchema.type(ctx).create(), false).scrollIntoView());
    return true;
  };

// Cmd+A: this cell's text; again, every cell of the table; again, the note
// (the base keymap's, by answering false). A sheet has no note around it:
// there it stays on every cell.
const selectWider: Command = (state, dispatch) => {
  const selection = state.selection;
  const spare = spareOf(state);
  if (spare) {
    // From a spare cell of a sheet: every cell of its table.
    const { map } = tableAt(state.doc, spare.table + 1);
    dispatch?.(state.tr.setSelection(CellSelection.create(state.doc, spare.table + 1 + map.map[0], spare.table + 1 + map.map[map.map.length - 1])));
    return true;
  }
  const $cell = selection instanceof CellSelection ? selection.$anchorCell : typingCell(selection);
  if (!$cell) return false;
  let wider: Selection | null = null;
  if (selection instanceof CellSelection) {
    if (selection.isRowSelection() && selection.isColSelection()) return sheetShown(state);
  } else {
    const text = textOf(state.doc, $cell.pos);
    if (!text.empty && !(text.from === selection.from && text.to === selection.to)) wider = text;
  }
  if (!wider) {
    const start = $cell.start(-1);
    const { map } = tableAt(state.doc, start);
    wider = CellSelection.create(state.doc, start + map.map[0], start + map.map[map.map.length - 1]);
  }
  dispatch?.(state.tr.setSelection(wider));
  return true;
};

// Esc: the cell the caret is in, selected, as a spreadsheet leaves a cell
// it was typing in. Arrows then go from cell to cell.
const selectCell: Command = (state, dispatch) => {
  const $cell = typingCell(state.selection);
  if (!$cell) return false;
  dispatch?.(state.tr.setSelection(new CellSelection($cell)));
  return true;
};

// A key that rearranges rows is the table's whenever the selection is in
// one, also where it can do nothing (the header row does not move): left to
// the browser, Cmd+Shift+Backspace would delete the cell's text.
const inTable =
  (command: Command): Command =>
  (state, dispatch) => {
    if (!selectedLines(state)) return false;
    command(state, dispatch);
    return true;
  };

// Above Milkdown's own entries for the same keys (its table keymap is 100).
const FIRST = 200;

const typingKeys = $shortcut((ctx) => ({
  Enter: { key: "Enter", onRun: () => cellBelow, priority: FIRST },
  "Shift-Enter": { key: "Shift-Enter", onRun: () => lineBreak(ctx), priority: FIRST },
  "Alt-Enter": { key: "Alt-Enter", onRun: () => lineBreak(ctx), priority: FIRST },
  Tab: { key: "Tab", onRun: () => cellAfter, priority: FIRST },
  "Shift-Tab": { key: "Shift-Tab", onRun: () => cellBefore, priority: FIRST },
  "Mod-a": { key: "Mod-a", onRun: () => selectWider, priority: FIRST },
  Escape: { key: "Escape", onRun: () => selectCell, priority: FIRST },
  // The table as a sheet; in the sheet, back to the table in the note.
  "Mod-Alt-Enter": { key: "Mod-Alt-Enter", onRun: () => toggleSheet, priority: FIRST },
}));

// Rows from the keyboard, while typing and while cells are selected: a row
// above or below (Cmd+Option+arrow), the rows moved (Option+Shift+arrow),
// the rows removed (Cmd+Shift+Backspace).
const rowKeys = $shortcut(() => ({
  "Mod-Alt-ArrowUp": { key: "Mod-Alt-ArrowUp", onRun: () => inTable(insertRow("above")), priority: FIRST },
  "Mod-Alt-ArrowDown": { key: "Mod-Alt-ArrowDown", onRun: () => inTable(insertRow("below")), priority: FIRST },
  "Alt-Shift-ArrowUp": { key: "Alt-Shift-ArrowUp", onRun: () => inTable(move("row", -1)), priority: FIRST },
  "Alt-Shift-ArrowDown": { key: "Alt-Shift-ArrowDown", onRun: () => inTable(move("row", 1)), priority: FIRST },
  "Mod-Shift-Backspace": { key: "Mod-Shift-Backspace", onRun: () => inTable(deleteRows), priority: FIRST },
}));

/* ---------- Keys while cells are selected ---------- */

const ARROWS: Record<string, ["horiz" | "vert", 1 | -1]> = {
  ArrowLeft: ["horiz", -1],
  ArrowRight: ["horiz", 1],
  ArrowUp: ["vert", -1],
  ArrowDown: ["vert", 1],
};

// A key that types something: the selection gives way to the text of the
// cell it started in, and the key then replaces that as any typing would.
// (Left alone, the key press replaces the cell the selection ENDED in and
// empties the others.)
const types = (event: KeyboardEvent) =>
  !event.metaKey &&
  !event.ctrlKey &&
  (event.key.length === 1 || event.key === "Dead" || event.key === "Process" || event.keyCode === 229);

// Delete on whole rows or whole columns that hold nothing takes them away
// (on cells that hold something, prosemirror-tables empties them first). The
// header row stays, and so does the last row under it: a table is both.
function removeEmptyLines(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const selection = state.selection as CellSelection;
  const rows = selection.isRowSelection();
  const cols = selection.isColSelection();
  if (!rows && !cols) return false;
  let empty = true;
  selection.forEachCell((cell) => {
    if (cell.firstChild && cell.firstChild.content.size > 0) empty = false;
  });
  if (!empty) return false;
  if (rows && cols) return deleteTable(state, dispatch);
  if (cols) return deleteColumn(state, dispatch);
  const rect = selectedRect(state);
  const left = rect.map.height - 1 - (rect.bottom - rect.top);
  if (rect.top > 0 && left > 0) deleteRow(state, dispatch);
  return true;
}

/** Whether the caret is where an arrow key would take it out of its
 *  cell's text. */
function atTextEdge(view: EditorView, selection: Selection, axis: "horiz" | "vert", dir: 1 | -1): boolean {
  if (!selection.empty) return false;
  const $head = selection.$head;
  if (axis === "vert") return view.endOfTextblock(dir < 0 ? "up" : "down");
  return $head.parentOffset === (dir < 0 ? 0 : $head.parent.content.size);
}

// A spare cell of a sheet selected (tableSpare.ts): the arrows, Tab and
// Return walk the grid from it, back into the table too. A key that types
// makes the cell one of the table's first, and then types in it. Nothing
// else has anything to act on there, and the keys that would move the
// browser's own caret, or delete at it, do nothing: a key that deletes
// whatever else is held with it, and the two a Mac's Control makes of H
// and D (the editor's own answer to those is to select the row before).
function spareKeys(view: EditorView, event: KeyboardEvent, spare: SpareCell): boolean {
  if (event.key === "Backspace" || event.key === "Delete") return true;
  if (APPLE && event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "h" || event.key === "d")) return true;
  if (event.metaKey || event.ctrlKey) return false;
  const go = (rows: number, cols: number): true => {
    const next = gridStep(view, spare.table, spare, rows, cols);
    if (next) view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
    return true;
  };
  const arrow = ARROWS[event.key];
  if (arrow) return event.shiftKey || event.altKey ? true : arrow[0] === "horiz" ? go(0, arrow[1]) : go(arrow[1], 0);
  if (event.key === "Tab") return go(0, event.shiftKey ? -1 : 1);
  if (event.key === "Enter") return event.altKey ? true : go(event.shiftKey ? -1 : 1, 0);
  if (event.key === "PageUp" || event.key === "PageDown") {
    const pane = paneOf(view.dom);
    pane?.scrollBy(0, (event.key === "PageDown" ? 0.9 : -0.9) * pane.clientHeight);
    return true;
  }
  if (types(event)) {
    growToType(view);
    return false;
  }
  return ["Home", "End", "F2"].includes(event.key);
}

function cellKeys(view: EditorView, event: KeyboardEvent): boolean {
  const { state } = view;
  const selection = state.selection;
  const arrow = ARROWS[event.key];
  const sheet = sheetShown(state);
  // The key that leaves a table for the line under it (Cmd+Return) has
  // nowhere to go from a sheet.
  if (sheet && event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey) return true;

  const spare = spareOf(state);
  if (spare) return spareKeys(view, event, spare);

  if (selection instanceof CellSelection) {
    if (event.metaKey || event.ctrlKey) return false;
    if (arrow) {
      // With Option it is a key of the keymap's (the rows moved).
      if (event.altKey) return false;
      const [axis, dir] = arrow;
      // Shift: one cell further, and nothing at the table's edge.
      if (event.shiftKey) {
        const $head = nextCell(selection.$headCell, axis, dir);
        if ($head) view.dispatch(state.tr.setSelection(new CellSelection(selection.$anchorCell, $head)).scrollIntoView());
        return true;
      }
      // Alone: the one cell next to where the selection started. Past the
      // top or the bottom is out of the table, as it is while typing; a
      // sheet's arrows go on to its spare cells, and stop at its edge.
      const $cell = selection.$anchorCell;
      const $next = nextCell($cell, axis, dir);
      const next = $next
        ? new CellSelection($next)
        : (stepInSheet(view, $cell, axis === "vert" ? dir : 0, axis === "horiz" ? dir : 0) ??
          (axis === "horiz" || sheet
            ? new CellSelection($cell)
            : Selection.near(state.doc.resolve(dir < 0 ? $cell.before(-1) : $cell.after(-1)), dir)));
      if (!next.eq(selection)) view.dispatch(state.tr.setSelection(next).scrollIntoView());
      return true;
    }
    // Return, and a spreadsheet's F2: a caret at the end of the cell's text.
    if ((event.key === "Enter" && !event.shiftKey && !event.altKey) || event.key === "F2") {
      if (!view.editable) return true;
      const text = textOf(state.doc, selection.$anchorCell.pos);
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, text.to)).scrollIntoView());
      return true;
    }
    if (event.key === "Backspace" || event.key === "Delete") return removeEmptyLines(state, view.dispatch);
    if (types(event)) view.dispatch(state.tr.setSelection(textOf(state.doc, selection.$anchorCell.pos)));
    return false;
  }

  // Typing in a sheet's cell: an arrow that has no more text to cross
  // selects the cell that way, a spare one past the table's last row and
  // column, and at the sheet's edge does nothing.
  if (sheet && arrow && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
    const $cell = typingCell(selection);
    if ($cell && atTextEdge(view, selection, arrow[0], arrow[1])) {
      const [axis, dir] = arrow;
      const next = stepInSheet(view, $cell, axis === "vert" ? dir : 0, axis === "horiz" ? dir : 0);
      if (next) view.dispatch(state.tr.setSelection(next).scrollIntoView());
      return true;
    }
  }

  // A selection from the note that took a table in (`contained` below) has
  // its head at the table's far end. Shift+arrow back toward where it
  // started lets go of the table whole; left to themselves the browser
  // would move into the table and prosemirror-tables would start selecting
  // cells from there.
  if (arrow && event.shiftKey && !event.metaKey && !event.ctrlKey && selection instanceof TextSelection) {
    const table = tableAround(selection.$head);
    if (!table || tableAround(selection.$anchor)?.pos === table.pos) return false;
    const before = selection.anchor < table.pos;
    if (arrow[1] < 0 !== before) return false;
    const outside = Selection.findFrom(
      state.doc.resolve(before ? table.pos : table.pos + table.node.nodeSize),
      before ? -1 : 1,
      true,
    );
    if (outside) {
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, selection.anchor, outside.head)).scrollIntoView());
    }
    return true;
  }
  return false;
}

// A sheet that cannot be changed is still walked with the keys and copied
// from. The editor hears no key in a view that is not editable, so the keys
// that only move the selection are answered here, as they are in a sheet
// that can be changed: the arrows (with Shift, more cells), Tab and
// Shift+Tab, Select All, and the key that goes back to the note.
function readingKeys(view: EditorView, event: KeyboardEvent): boolean {
  const { state } = view;
  if (view.editable || !sheetShown(state)) return false;
  const mod = event.metaKey || event.ctrlKey;
  let done = false;
  if (ARROWS[event.key] && !mod && !event.altKey) done = cellKeys(view, event);
  else if (event.key === "Tab" && !mod && !event.altKey) {
    const next = cellBeside(state, event.shiftKey ? -1 : 1);
    if (next !== null) view.dispatch(state.tr.setSelection(new CellSelection(state.doc.resolve(next))).scrollIntoView());
    done = true;
  } else if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") done = selectWider(state, view.dispatch);
  else if (mod && event.altKey && event.key === "Enter") done = toggleSheet(state, view.dispatch, view);
  if (done) event.preventDefault();
  return done;
}

/* ---------- Selections put right ---------- */

/** What a text selection that is neither state becomes; null when it is
 *  already one of them. */
function contained(state: EditorState): Selection | null {
  const selection = state.selection;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { $anchor, $head } = selection;
  const doc = state.doc;
  const from = tableAround($anchor);
  const to = tableAround($head);
  if (!from && !to) return null;
  if (from && to && from.pos === to.pos) {
    // Two cells of one table: those cells, and the ones between. A selection
    // that ends at the very start of the next cell took nothing from it:
    // prosemirror-tables makes that one the first cell's text.
    const $a = cellAround($anchor);
    const $h = cellAround($head);
    if (!$a || !$h || $a.pos === $h.pos || selection.$to.parentOffset === 0) return null;
    return new CellSelection($a, $h);
  }
  // A table one end is in and the other is not: all of it, so that typing
  // over the selection or deleting it takes the table whole, never some of
  // its rows.
  const forward = selection.anchor < selection.head;
  const edge = (table: Around, end: boolean): number => {
    const found = Selection.findFrom(doc.resolve(end ? table.pos + table.node.nodeSize : table.pos), end ? -1 : 1, true);
    return found ? found.head : end ? table.pos + table.node.nodeSize : table.pos;
  };
  const anchor = from ? edge(from, !forward) : selection.anchor;
  const head = to ? edge(to, forward) : selection.head;
  if (anchor === selection.anchor && head === selection.head) return null;
  return TextSelection.create(doc, anchor, head);
}

/** The cell the selection started in, as its position; -1 outside a table. */
const anchorCell = (selection: Selection): number =>
  selection instanceof CellSelection ? selection.$anchorCell.pos : (cellAround(selection.$anchor)?.pos ?? -1);

/* ---------- How selected cells look ---------- */

// More cells than this selected in a sheet, and the ones marked are those
// in the rows in view and around them (the sheet's frame says which, and
// says again as it scrolls): a mark is a decoration, and one for each of a
// big table's cells is most of a second's work on every change.
const MARK_ALL = 1500;

// Each selected cell is marked, with which of its sides are on the
// selection's edge, so App.css can lay ONE wash over all of them with one
// outline around it, and which cell the selection started in, which stays
// clear (the cell typing goes to). prosemirror-tables' own marks are taken
// out (`withoutCellMarks`): they are one for every cell, always.
function outline(state: EditorState): DecorationSet | null {
  const selection = state.selection;
  if (!(selection instanceof CellSelection)) return null;
  const $anchor = selection.$anchorCell;
  const start = $anchor.start(-1);
  const { table, map } = tableAt(state.doc, start);
  const rect = map.rectBetween($anchor.pos - start, selection.$headCell.pos - start);
  const near = (rect.bottom - rect.top) * (rect.right - rect.left) > MARK_ALL ? rowsNear(state) : null;
  const decorations: Decoration[] = [];
  const mark = (row: number) => {
    for (let col = rect.left; col < rect.right; col++) {
      const at = map.map[row * map.width + col];
      const cell = table.nodeAt(at);
      if (!cell) continue;
      const pos = start + at;
      const names = [
        "selectedCell",
        row === rect.top && "selected-top",
        row === rect.bottom - 1 && "selected-bottom",
        col === rect.left && "selected-left",
        col === rect.right - 1 && "selected-right",
        pos === $anchor.pos && "selected-first",
      ].filter(Boolean);
      decorations.push(Decoration.node(pos, pos + cell.nodeSize, { class: names.join(" ") }));
    }
  };
  const from = near ? Math.max(rect.top, near.from) : rect.top;
  const to = near ? Math.min(rect.bottom, near.to) : rect.bottom;
  // A frozen header row is in view wherever a sheet is scrolled to.
  if (near && rect.top === 0 && from > 0 && frozenOf(table).header) mark(0);
  for (let row = from; row < to; row++) mark(row);
  return DecorationSet.create(state.doc, decorations);
}

/** prosemirror-tables' editing plugin without the marks it gives selected
 *  cells: `outline` above makes them. */
const withoutCellMarks = (plugin: Plugin): Plugin =>
  plugin.spec.key === tableEditingKey
    ? new Plugin({ ...plugin.spec, props: { ...plugin.spec.props, decorations: undefined } })
    : plugin;

/* ---------- The plugin ---------- */

// Text that reaches a spare cell with no key before it (dictated, picked
// from a palette of symbols, the start of a composition): the cell is made
// one of the table's, and the text goes in it.
const TEXT_INPUT = new Set(["insertText", "insertCompositionText", "insertFromComposition", "insertReplacementText"]);

function spareInput(view: EditorView, event: InputEvent): boolean {
  if (!spareOf(view.state)) return false;
  if (TEXT_INPUT.has(event.inputType) && growToType(view)) return false;
  // Anything else the browser would do at its own caret is done nowhere.
  event.preventDefault();
  return true;
}

/** Text ProseMirror is about to put at the selection, while that is a
 *  spare cell: in the cell it is made. */
function spareText(view: EditorView, text: string): boolean {
  if (!spareOf(view.state)) return false;
  if (growToType(view)) view.dispatch(view.state.tr.insertText(text).scrollIntoView());
  return true;
}

const cellsPlugin = () =>
  new Plugin({
    key: new PluginKey("doklin-table-cells"),
    props: {
      handleKeyDown: cellKeys,
      handleTextInput: (view, _from, _to, text) => spareText(view, text),
      handleDOMEvents: { keydown: readingKeys, beforeinput: spareInput },
      decorations: outline,
    },
    appendTransaction(_trs, _oldState, state) {
      const fixed = contained(state);
      return fixed ? state.tr.setSelection(fixed) : null;
    },
  });

// One undo step for each cell's edits, and one for each command
// (tableCommands.ts): the history's group ends when the caret is in another
// cell, whatever took it there, and after a command. It ends after what the
// other plugins add to that change (the paragraph a table made at the note's
// end gets under it), which is why this plugin is the last of them all:
// anything added after the end is a step of its own to undo.
const stepsPlugin = () =>
  new Plugin({
    key: new PluginKey("doklin-table-steps"),
    appendTransaction(trs, oldState, state) {
      // What is typed in a spare cell of a sheet goes on in the cell made
      // for it (tableSpare.ts): the two are one step.
      if (trs.some(grewToType)) return null;
      const was = trs.reduce((pos, t) => (pos < 0 ? pos : t.mapping.map(pos)), anchorCell(oldState.selection));
      return anchorCell(state.selection) === was && !trs.some(isTableCommand) ? null : closeHistory(state.tr);
    },
  });

/* ---------- The slash menu ---------- */

// Every entry of Crepe's slash menu is a block (a heading, a list, a table,
// a picture), and a cell holds none of them: "/table" in a cell cut the
// table in three. So the menu stays shut in a table, and a slash typed
// there is a slash. Crepe has no say in when its menu shows; this wraps the
// plugin spec it registers, found by the name its slash factory gives it.
const SLASH_MENU = "CREPE_MENU_SLASH_SPEC";

export function keepSlashMenuOutOfTables(ctx: Ctx) {
  ctx.update<PluginSpec<unknown>, string>(SLASH_MENU, (spec) => ({
    ...spec,
    view: (editorView) => {
      const menu = spec.view?.(editorView) as (PluginView & { hide?: () => void }) | undefined;
      return {
        update: (view, prev) => {
          if (tableAround(view.state.selection.$head)) menu?.hide?.();
          else menu?.update?.(view, prev);
        },
        destroy: () => menu?.destroy?.(),
      };
    },
  }));
}

/* ---------- Set-up ---------- */

// tables.ts puts these in an editor, beside the rest of what a table is.

/** The plugins of all of the above, beside the node view (`tableView`, or
 *  tableResize.ts's where columns are resized). */
export const tableCells = [typingKeys, rowKeys].flat();

/** .config() entry. */
export function enableTableCells(ctx: Ctx) {
  // Return moves down a table (above); Cmd+Return is what leaves it.
  ctx.update(tableKeymap.key, (prev) => ({ ...prev, ExitTable: { ...prev.ExitTable, shortcuts: "Mod-Enter" } }));
  ctx.update(editorStateOptionsCtx, (prev) => (options) => {
    const opts = prev(options);
    return { ...opts, plugins: [cellsPlugin(), ...(opts.plugins ?? []).map(withoutCellMarks), stepsPlugin()] };
  });
}
