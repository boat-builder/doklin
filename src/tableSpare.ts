// The cells a sheet shows beyond its table: spare rows under it and spare
// columns beside it, so a sheet is a grid to the edges of its pane and past
// them, as a spreadsheet is, and a table gets longer or wider by being
// typed past its end.
//
// A spare cell is nothing in the note. The sheet's frame draws them
// (tableSheetFrame.ts), and one of them can be the selection: `SpareCell`,
// a selection of a kind of its own, as a gap cursor is. It stands at the
// table's end and holds none of its cells, so nothing made for a table's
// cells takes it for one: no command, no menu, no key of theirs.
//
// Selecting a spare cell, walking over spare cells and leaving them again
// change nothing. What is typed or pasted in one makes the table as big as
// it takes to hold that cell (rows and columns up to it, empty), and goes
// on in the cell it now is. That is one step to undo with what was typed.
//
// What is here: the selection, where the keys take it, and the table
// growing under it. The keys themselves are with a table's other keys
// (tableCells.ts), the pointer with the sheet's (tableSheet.ts), the paste
// with the table's (tableClipboard.ts).

import { closeHistory } from "@milkdown/kit/prose/history";
import { Slice, type Node } from "@milkdown/kit/prose/model";
import { Selection, TextSelection, type EditorState, type SelectionBookmark, type Transaction } from "@milkdown/kit/prose/state";
import { CellSelection, TableMap } from "@milkdown/kit/prose/tables";
import type { Mappable } from "@milkdown/kit/prose/transform";
import type { EditorView } from "@milkdown/kit/prose/view";
import { cellPosition, grownRows } from "./tableCommands";

/* ---------- How many, and how big ---------- */

/** How many rows and columns a sheet shows past its table at least. It
 *  shows more where its pane is bigger than that, so the grid fills the
 *  pane wherever the sheet is scrolled to: the frame says how many
 *  (`SpareGrid`). How big a spare cell is, is the page's to say
 *  (styles/sheet.css). */
export const SPARE_ROWS = 30;
export const SPARE_COLUMNS = 20;

/** A cell of a sheet's grid: its row and its column, counted from the
 *  table's first row and first column. */
export type GridCell = { row: number; col: number };

/** The spare cells a sheet shows, as its frame draws them. */
export type SpareGrid = {
  /** Rows and columns past the table's own. */
  rows: number;
  cols: number;
  /** The spare cell at a point of the window, where `target` is what the
   *  pointer is on; null where there is none. */
  at: (x: number, y: number, target: EventTarget | null) => GridCell | null;
  /** Where a spare cell is in the window; null when it is not drawn. */
  box: (cell: GridCell) => { top: number; left: number; bottom: number; right: number } | null;
};

const grids = new WeakMap<EditorView, () => SpareGrid | null>();

/** The frame's word on the spare cells it draws: asked when it is needed. */
export const spareGridBy = (view: EditorView, grid: () => SpareGrid | null): void => void grids.set(view, grid);

/** The spare cells of the sheet a view shows; null where it shows none, or
 *  cannot be changed: there is nothing to type in one. */
export const spareGrid = (view: EditorView): SpareGrid | null => (view.editable ? (grids.get(view)?.() ?? null) : null);

/* ---------- The selection ---------- */

const isTable = (node: Node | null | undefined): node is Node => !!node && node.type.spec.tableRole === "table";

class SpareBookmark implements SelectionBookmark {
  constructor(
    private table: number,
    private row: number,
    private col: number,
  ) {}

  map(mapping: Mappable): SelectionBookmark {
    return new SpareBookmark(mapping.map(this.table, 1), this.row, this.col);
  }

  resolve(doc: Node): Selection {
    const table = Math.min(this.table, doc.content.size);
    return gridSelection(doc, table, { row: this.row, col: this.col }) ?? Selection.near(doc.resolve(table));
  }
}

/** A spare cell of a sheet, selected. */
export class SpareCell extends Selection {
  /** `table`: where the sheet's table is, as the position before it. */
  constructor(
    doc: Node,
    readonly table: number,
    readonly row: number,
    readonly col: number,
  ) {
    const node = doc.nodeAt(table);
    if (!isTable(node)) throw new RangeError("no table at this position");
    // The table's end, inside it: in no row, so in no cell.
    const $end = doc.resolve(table + node.nodeSize - 1);
    super($end, $end);
  }

  map(doc: Node, mapping: Mappable): Selection {
    const table = mapping.mapResult(this.table, 1);
    const still = table.deleted ? null : gridSelection(doc, table.pos, this);
    return still ?? Selection.near(doc.resolve(mapping.map(this.head)));
  }

  content(): Slice {
    return Slice.empty;
  }

  // A spare cell holds nothing and is nowhere in the note: there is
  // nothing of it to replace, and nowhere there to put anything. Whatever
  // would write at the selection (a command that inserts, text ProseMirror
  // types itself) writes nothing; typing and pasting have their own way
  // in (`growToType`, the table's paste).
  replace(): void {}

  replaceWith(): void {}

  eq(other: Selection): boolean {
    return other instanceof SpareCell && other.table === this.table && other.row === this.row && other.col === this.col;
  }

  toJSON(): { type: string; table: number; row: number; col: number } {
    return { type: "spare-cell", table: this.table, row: this.row, col: this.col };
  }

  static fromJSON(doc: Node, json: { table: number; row: number; col: number }): Selection {
    const found = gridSelection(doc, json.table, json);
    if (!found) throw new RangeError("no table at this position");
    return found;
  }

  getBookmark(): SelectionBookmark {
    return new SpareBookmark(this.table, this.row, this.col);
  }
}

// Nothing of the page is selected: no caret, no highlight.
SpareCell.prototype.visible = false;
Selection.jsonID("spare-cell", SpareCell);

/** A cell of the grid around the table at `table`, selected: one of the
 *  table's cells where it is one, otherwise a spare cell. Null where there
 *  is no table. */
export function gridSelection(doc: Node, table: number, { row, col }: GridCell): Selection | null {
  const node = doc.nodeAt(table);
  if (!isTable(node)) return null;
  const map = TableMap.get(node);
  if (row < map.height && col < map.width) return CellSelection.create(doc, table + 1 + map.map[row * map.width + col]);
  return new SpareCell(doc, table, row, col);
}

/** The cell of the table nearest a spare cell: where the selection goes
 *  when there are no spare cells to stand on (the note is shown again). */
export function nearestCell(doc: Node, spare: SpareCell): Selection {
  const map = TableMap.get(doc.nodeAt(spare.table) as Node);
  return gridSelection(doc, spare.table, { row: Math.min(spare.row, map.height - 1), col: Math.min(spare.col, map.width - 1) }) as Selection;
}

/* ---------- Walking the grid ---------- */

/** The cell of the grid one step from `from` in the sheet a view shows: a
 *  cell of the table, or a spare one. Null past the grid's edge, and where
 *  the step leaves the table and the sheet has no spare cells. */
export function gridStep(view: EditorView, table: number, from: GridCell, rows: number, cols: number): Selection | null {
  const { doc } = view.state;
  const node = doc.nodeAt(table);
  if (!isTable(node)) return null;
  const map = TableMap.get(node);
  const spare = spareGrid(view);
  const row = from.row + rows;
  const col = from.col + cols;
  if (row < 0 || col < 0) return null;
  if (row >= map.height + (spare?.rows ?? 0) || col >= map.width + (spare?.cols ?? 0)) return null;
  return gridSelection(doc, table, { row, col });
}

/* ---------- The table grown ---------- */

const GROWN = "doklin-table-grown-to-type";

/** Whether a transaction grew a table under what is being typed past its
 *  end: the typing that follows is the same step to undo. */
export const grewToType = (tr: Transaction): boolean => tr.getMeta(GROWN) === true;

/** The spare cell selected made a cell of the table, with the caret in it:
 *  what is typed next is typed there. False where no spare cell is
 *  selected, or the note cannot be changed. */
export function growToType(view: EditorView): boolean {
  const { state } = view;
  const spare = state.selection;
  if (!(spare instanceof SpareCell) || !view.editable) return false;
  const tr = state.tr;
  const start = spare.table + 1;
  const table = state.doc.nodeAt(spare.table) as Node;
  // One step, the whole table's: whatever is typed in it next lies in what
  // this step changed, which is what makes the two one step to undo.
  tr.replaceWith(start, start + table.content.size, grownRows(state.schema, table, spare.row + 1, spare.col + 1));
  tr.setSelection(TextSelection.create(tr.doc, cellPosition(tr.doc, start, spare.row, spare.col) + 2));
  view.dispatch(closeHistory(tr).setMeta(GROWN, true).scrollIntoView());
  return true;
}

/** The spare cell a state has selected, if it has one. */
export const spareOf = (state: EditorState): SpareCell | null => (state.selection instanceof SpareCell ? state.selection : null);
