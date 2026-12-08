// What makes and rearranges a table: a new table, rows and columns added,
// copied, moved, sorted, emptied and removed, a column's alignment, and the
// colours of its rows, columns and cells. The
// grips and the bars (tableGrips.ts), the menus (TableMenu.tsx, the slash
// menu's Table) and the keys (tableCells.ts) all run these, so each does
// one thing however it was asked for, and none of them depends on what is
// on screen.
//
// A Doklin table is a markdown table: a header row and at least one row
// under it, every row the same number of cells, no cell joined to another.
// So a command takes the table's rows as a list, changes the list and puts
// it back; nothing here knows about spans, and a table that has them (none
// is ever made here) is left alone. What the format asks for, each command
// keeps: the header row stays first and is never removed, a row stays under
// it, a column stays, and every cell of a column is aligned as its header
// is (nothing else keeps that: a new cell takes its column's alignment
// here, and a pasted table is put right as it comes in, tableClipboard.ts).
// A command that cannot keep that answers false, which is also how a menu
// knows to grey its entry out.
//
// Every command is one undo step: `isTableCommand` is how tableCells.ts
// knows to end the step after it too.

import { closeHistory } from "@milkdown/kit/prose/history";
import type { Node, ResolvedPos, Schema } from "@milkdown/kit/prose/model";
import {
  TextSelection,
  type Command,
  type EditorState,
  type Selection,
  type Transaction,
} from "@milkdown/kit/prose/state";
import { CellSelection, TableMap, cellAround, deleteCellSelection, deleteTable } from "@milkdown/kit/prose/tables";
import { colourNamed, frozenSaid, type Frozen, type FrozenSet, type TableColour } from "./tableColour";
import { sortOrder } from "./tableSort";

/* ---------- Where a selection is ---------- */

/** The cell a selection is wholly inside (typing), as the position before
 *  it; null for cells selected, and for anything that leaves one cell. */
export function typingCell(selection: Selection): ResolvedPos | null {
  if (selection instanceof CellSelection) return null;
  const $from = cellAround(selection.$from);
  const $to = cellAround(selection.$to);
  return $from && $to && $from.pos === $to.pos ? $from : null;
}

/** Where the cell in this row and column is, in a table whose rows start
 *  at `start`. */
export const cellPosition = (doc: Node, start: number, row: number, col: number): number => {
  const table = doc.nodeAt(start - 1);
  if (!table) throw new RangeError("no table at this position");
  const map = TableMap.get(table);
  return start + map.map[row * map.width + col];
};

/** A table, and the rows and columns of it something is about. */
export type Lines = {
  table: Node;
  /** Where the table's first row starts: one past the table itself. */
  start: number;
  width: number;
  height: number;
  /** The rows `top` up to `bottom`, the columns `left` up to `right`. */
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** The cell it started in: the caret's, or a selection's first. */
  row: number;
  col: number;
};

type Rect = { top: number; bottom: number; left: number; right: number };

function linesOf(table: Node, start: number, rect: Rect, row: number, col: number): Lines | null {
  const map = TableMap.get(table);
  for (let r = 0; r < table.childCount; r++) if (table.child(r).childCount !== map.width) return null;
  return { table, start, width: map.width, height: map.height, ...rect, row, col };
}

/** The table at `pos`, all of it. */
function tableLines(doc: Node, pos: number): Lines | null {
  const table = doc.nodeAt(pos);
  if (!table || table.type.spec.tableRole !== "table") return null;
  const map = TableMap.get(table);
  return linesOf(table, pos + 1, { top: 0, bottom: map.height, left: 0, right: map.width }, 0, 0);
}

/** The rows and columns the selection covers: the caret's cell, or the
 *  cells selected. Null outside a table. */
export function selectedLines(state: EditorState): Lines | null {
  const selection = state.selection;
  const $cell = selection instanceof CellSelection ? selection.$anchorCell : typingCell(selection);
  if (!$cell) return null;
  const table = $cell.node(-1);
  const start = $cell.start(-1);
  const map = TableMap.get(table);
  const at = map.findCell($cell.pos - start);
  const rect =
    selection instanceof CellSelection ? map.rectBetween($cell.pos - start, selection.$headCell.pos - start) : at;
  return linesOf(table, start, rect, at.top, at.left);
}

/* ---------- One step ---------- */

const COMMAND = "doklin-table-command";

/** Whether a transaction is one of these commands. */
export const isTableCommand = (tr: Transaction): boolean => tr.getMeta(COMMAND) === true;

const oneStep = (tr: Transaction): Transaction => closeHistory(tr).setMeta(COMMAND, true);

/* ---------- Rows as a list ---------- */

function children(node: Node): Node[] {
  const list: Node[] = [];
  node.forEach((child) => list.push(child));
  return list;
}

const withCells = (row: Node, cells: Node[]): Node => row.type.create(row.attrs, cells);

/** An empty row for under the header: each cell aligned as its column is. */
const emptyRow = (schema: Schema, header: Node): Node =>
  schema.nodes.table_row.create(
    null,
    children(header).map((cell) => schema.nodes.table_cell.createAndFill({ alignment: cell.attrs.alignment }) as Node),
  );

/** A row as one for under the header: the header row's copy is an ordinary
 *  row, coloured as the header row is (a column's colour stays with the
 *  column: a cell under the header says none). */
const bodyRow = (schema: Schema, row: Node): Node =>
  row.type === schema.nodes.table_row
    ? row
    : schema.nodes.table_row.create(
        { colour: row.attrs.colour as string | null },
        children(row).map((cell) => schema.nodes.table_cell.create(cell.attrs, cell.content)),
      );

/** A table's rows as at least `height` rows of at least `width` cells:
 *  empty columns added at its right end, then empty rows at its foot. */
export function grownRows(schema: Schema, table: Node, height: number, width: number): Node[] {
  let rows = children(table);
  if (rows.some((row) => row.childCount < width)) {
    rows = rows.map((row) => {
      const cells = children(row);
      while (cells.length < width) cells.push(cells[0].type.createAndFill() as Node);
      return withCells(row, cells);
    });
  }
  while (rows.length < height) rows.push(emptyRow(schema, rows[0]));
  return rows;
}

/* ---------- Selections a command leaves ---------- */

/** A caret at the end of a cell's text. */
function caretAt(doc: Node, start: number, row: number, col: number): Selection {
  const pos = cellPosition(doc, start, row, col);
  return TextSelection.create(doc, pos + (doc.nodeAt(pos) as Node).nodeSize - 2);
}

/** The rows `top` up to `bottom`, whole. */
export const rowsAt = (doc: Node, start: number, top: number, bottom: number): Selection =>
  CellSelection.rowSelection(
    doc.resolve(cellPosition(doc, start, top, 0)),
    doc.resolve(cellPosition(doc, start, bottom - 1, 0)),
  );

/** The columns `left` up to `right`, whole. */
export const columnsAt = (doc: Node, start: number, left: number, right: number): Selection =>
  CellSelection.colSelection(
    doc.resolve(cellPosition(doc, start, 0, left)),
    doc.resolve(cellPosition(doc, start, 0, right - 1)),
  );

type Dispatch = ((tr: Transaction) => void) | undefined;

/** The table's rows put back as `rows`. A caret is brought into view; cells
 *  selected are not, or sorting a long table would jump to its end. */
function put(state: EditorState, dispatch: Dispatch, lines: Lines, rows: Node[], after: (doc: Node) => Selection): true {
  if (dispatch) {
    const tr = state.tr.replaceWith(lines.start, lines.start + lines.table.content.size, rows);
    const selection = after(tr.doc);
    tr.setSelection(selection);
    dispatch(oneStep(selection instanceof CellSelection ? tr : tr.scrollIntoView()));
  }
  return true;
}

/* ---------- Widths ---------- */

/** Columns of the table at `pos` given widths, in the note's pixels, or
 *  none (null: such a column is as wide as what it holds): one step
 *  whatever the number of cells, with the selection left where it is.
 *  (prosemirror-tables keeps a column's width on every cell of it, and a
 *  change made cell by cell is a step for each: for every column of a long
 *  table, half a second.) False when nothing changes. */
export const setColumnWidths =
  (pos: number, widths: Map<number, number | null>): Command =>
  (state, dispatch) => {
    const lines = tableLines(state.doc, pos);
    if (!lines) return false;
    let changed = false;
    const rows = children(lines.table).map((row) => {
      let touched = false;
      const cells = children(row).map((cell, col) => {
        const width = widths.get(col);
        const was = cell.attrs.colwidth as number[] | null | undefined;
        if (width === undefined || (width === null ? !was : was && was[0] === width)) return cell;
        touched = true;
        return cell.type.create({ ...cell.attrs, colwidth: width === null ? null : [width] }, cell.content, cell.marks);
      });
      if (!touched) return row;
      changed = true;
      return withCells(row, cells);
    });
    if (!changed) return false;
    if (dispatch) {
      // No cell changes size: the selection is where it was, position for
      // position.
      const tr = state.tr.replaceWith(lines.start, lines.start + lines.table.content.size, rows);
      dispatch(oneStep(tr.setSelection(state.selection.getBookmark().resolve(tr.doc))));
    }
    return true;
  };

/** The columns selected, each as wide as what it holds again: the width a
 *  border was dragged to is dropped. False when none of them has one. */
export const fitColumns: Command = (state, dispatch) => {
  const lines = selectedLines(state);
  if (!lines) return false;
  const none = new Map<number, null>();
  for (let col = lines.left; col < lines.right; col++) none.set(col, null);
  return setColumnWidths(lines.start - 1, none)(state, dispatch);
};

/* ---------- A new table ---------- */

/** A table of empty cells: a header row and `rows - 1` rows under it. */
function emptyTable(schema: Schema, rows: number, columns: number): Node {
  const { table, table_header_row, table_row, table_header, table_cell } = schema.nodes;
  const line = (row: typeof table_row, cell: typeof table_cell) =>
    row.create(null, Array.from({ length: columns }, () => cell.createAndFill() as Node));
  return table.create(null, [
    line(table_header_row, table_header),
    ...Array.from({ length: Math.max(rows, 2) - 1 }, () => line(table_row, table_cell)),
  ]);
}

/** A new table where the caret is, and the caret in its first cell. An
 *  empty paragraph becomes the table; after any other text the table goes
 *  below it. False where no table can stand: in a cell, in a code block. */
export const insertTable =
  (rows = 3, columns = 3): Command =>
  (state, dispatch) => {
    const { $from, $to } = state.selection;
    const block = $from.parent;
    if ($from.depth < 1 || !$from.sameParent($to) || !block.isTextblock || block.type.spec.code) return false;
    const empty = block.content.size === 0;
    const index = $from.index(-1);
    if (!$from.node(-1).canReplaceWith(empty ? index : index + 1, index + 1, state.schema.nodes.table)) return false;
    if (dispatch) {
      const table = emptyTable(state.schema, rows, columns);
      const at = empty ? $from.before() : $from.after();
      const tr = empty ? state.tr.replaceWith(at, $from.after(), table) : state.tr.insert(at, table);
      // Into the table, its header row, the first cell and that cell's text.
      tr.setSelection(TextSelection.create(tr.doc, at + 4));
      dispatch(oneStep(tr).scrollIntoView());
    }
    return true;
  };

/* ---------- Adding ---------- */

/** An empty row above or below the rows selected, and the caret in it.
 *  Nothing goes above the header. */
export const insertRow =
  (side: "above" | "below"): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    const at = lines && (side === "above" ? lines.top : lines.bottom);
    if (!lines || !at) return false;
    const rows = children(lines.table);
    rows.splice(at, 0, emptyRow(state.schema, rows[0]));
    return put(state, dispatch, lines, rows, (doc) => caretAt(doc, lines.start, at, lines.col));
  };

function columnAt(state: EditorState, dispatch: Dispatch, lines: Lines, at: number, row: number): true {
  const rows = children(lines.table).map((line) => {
    const cells = children(line);
    cells.splice(at, 0, cells[0].type.createAndFill() as Node);
    return withCells(line, cells);
  });
  return put(state, dispatch, lines, rows, (doc) => caretAt(doc, lines.start, row, at));
}

/** An empty column left or right of the columns selected, and the caret in
 *  it. */
export const insertColumn =
  (side: "left" | "right"): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    if (!lines) return false;
    return columnAt(state, dispatch, lines, side === "left" ? lines.left : lines.right, lines.row);
  };

/** A row at the end of the table at `pos`, and the caret in its first cell. */
export const appendRow =
  (pos: number): Command =>
  (state, dispatch) => {
    const lines = tableLines(state.doc, pos);
    if (!lines) return false;
    const rows = children(lines.table);
    rows.push(emptyRow(state.schema, rows[0]));
    return put(state, dispatch, lines, rows, (doc) => caretAt(doc, lines.start, lines.height, 0));
  };

/** A column at the end of the table at `pos`, and the caret in its header. */
export const appendColumn =
  (pos: number): Command =>
  (state, dispatch) => {
    const lines = tableLines(state.doc, pos);
    return lines ? columnAt(state, dispatch, lines, lines.width, 0) : false;
  };

/** A copy of the rows or columns selected, after them, and selected. The
 *  header row's copy goes under it. */
export const duplicate =
  (axis: "row" | "column"): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    if (!lines) return false;
    const rows = children(lines.table);
    if (axis === "row") {
      const copies = rows.slice(lines.top, lines.bottom).map((row) => bodyRow(state.schema, row));
      const at = Math.max(lines.bottom, 1);
      rows.splice(at, 0, ...copies);
      return put(state, dispatch, lines, rows, (doc) => rowsAt(doc, lines.start, at, at + copies.length));
    }
    const count = lines.right - lines.left;
    const wider = rows.map((row) => {
      const cells = children(row);
      cells.splice(lines.right, 0, ...cells.slice(lines.left, lines.right));
      return withCells(row, cells);
    });
    return put(state, dispatch, lines, wider, (doc) =>
      columnsAt(doc, lines.start, lines.right, lines.right + count),
    );
  };

/* ---------- Moving ---------- */

/** `list` with the `count` entries at `from` taken out and put in at `to`. */
function moved<T>(list: T[], from: number, count: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, count));
  return next;
}

/** The selection as it is, on the cells its own have gone to: `rows` down
 *  and `cols` along. */
function carried(state: EditorState, lines: Lines, rows: number, cols: number): (doc: Node) => Selection {
  const selection = state.selection;
  const map = TableMap.get(lines.table);
  const gone = ($cell: ResolvedPos, doc: Node): number => {
    const at = map.findCell($cell.pos - lines.start);
    return cellPosition(doc, lines.start, at.top + rows, at.left + cols);
  };
  if (selection instanceof CellSelection) {
    return (doc) =>
      new CellSelection(doc.resolve(gone(selection.$anchorCell, doc)), doc.resolve(gone(selection.$headCell, doc)));
  }
  const $cell = typingCell(selection) as ResolvedPos;
  return (doc) => {
    const pos = gone($cell, doc);
    return TextSelection.create(doc, pos + selection.anchor - $cell.pos, pos + selection.head - $cell.pos);
  };
}

/** The rows or columns the selection covers, one place along; the selection
 *  goes with them (a caret stays in its text). The header row does not
 *  move, and nothing moves above it. */
export const move =
  (axis: "row" | "column", by: 1 | -1): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    if (!lines) return false;
    const row = axis === "row";
    const from = row ? lines.top : lines.left;
    const count = (row ? lines.bottom : lines.right) - from;
    if (row ? from < 1 || from + by < 1 : from + by < 0) return false;
    if (from + by + count > (row ? lines.height : lines.width)) return false;
    const rows = children(lines.table);
    return put(
      state,
      dispatch,
      lines,
      row ? moved(rows, from, count, from + by) : rows.map((line) => withCells(line, moved(children(line), from, count, from + by))),
      carried(state, lines, row ? by : 0, row ? 0 : by),
    );
  };

/** One row or column of the table at `pos`, taken to another place and
 *  selected there (a grip dragged). The header row stays where it is. */
export const moveLine =
  (pos: number, axis: "row" | "column", from: number, to: number): Command =>
  (state, dispatch) => {
    const lines = tableLines(state.doc, pos);
    if (!lines || from === to) return false;
    const rows = children(lines.table);
    if (axis === "row") {
      if (from < 1 || to < 1 || to >= lines.height) return false;
      return put(state, dispatch, lines, moved(rows, from, 1, to), (doc) => rowsAt(doc, lines.start, to, to + 1));
    }
    if (to < 0 || to >= lines.width) return false;
    return put(
      state,
      dispatch,
      lines,
      rows.map((line) => withCells(line, moved(children(line), from, 1, to))),
      (doc) => columnsAt(doc, lines.start, to, to + 1),
    );
  };

/** The rows under the header, in the order the first column selected puts
 *  them (tableSort.ts). The columns stay selected. */
export const sortRows =
  (descending: boolean): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    if (!lines) return false;
    const [header, ...body] = children(lines.table);
    const texts = body.map((row) => row.child(lines.left).textBetween(0, row.child(lines.left).content.size, " ", " "));
    const order = sortOrder(texts, descending, new Date().getFullYear());
    return put(
      state,
      dispatch,
      lines,
      [header, ...order.map((from) => body[from])],
      (doc) => columnsAt(doc, lines.start, lines.left, lines.right),
    );
  };

/* ---------- Emptying and removing ---------- */

/** The cells selected, emptied where they are. */
export const clearCells: Command = (state, dispatch) =>
  deleteCellSelection(state, dispatch && ((tr) => dispatch(oneStep(tr))));

/** The rows selected, removed. Not the header row, and not the last row
 *  under it. */
export const deleteRows: Command = (state, dispatch) => {
  const lines = selectedLines(state);
  if (!lines || lines.top === 0 || lines.bottom - lines.top >= lines.height - 1) return false;
  const rows = children(lines.table);
  rows.splice(lines.top, lines.bottom - lines.top);
  return put(state, dispatch, lines, rows, (doc) =>
    caretAt(doc, lines.start, Math.min(lines.top, rows.length - 1), lines.col),
  );
};

/** The columns selected, removed. Not the last one. */
export const deleteColumns: Command = (state, dispatch) => {
  const lines = selectedLines(state);
  const count = lines ? lines.right - lines.left : 0;
  if (!lines || count >= lines.width) return false;
  const rows = children(lines.table).map((row) => {
    const cells = children(row);
    cells.splice(lines.left, count);
    return withCells(row, cells);
  });
  return put(state, dispatch, lines, rows, (doc) =>
    caretAt(doc, lines.start, lines.row, Math.min(lines.left, lines.width - count - 1)),
  );
};

/** The table the selection is in, removed. */
export const removeTable: Command = (state, dispatch) =>
  deleteTable(state, dispatch && ((tr) => dispatch(oneStep(tr).scrollIntoView())));

/* ---------- Alignment ---------- */

export type Alignment = "left" | "center" | "right";

/** How the columns selected are aligned, when they all are one way. A
 *  column the note says nothing about (`---`) is aligned left. */
export function alignmentOf(state: EditorState): Alignment | null {
  const lines = selectedLines(state);
  if (!lines) return null;
  const header = lines.table.child(0);
  const of = (col: number): Alignment => (header.child(col).attrs.alignment as Alignment | null) ?? "left";
  const first = of(lines.left);
  for (let col = lines.left; col < lines.right; col++) if (of(col) !== first) return null;
  return first;
}

/** Every cell of the columns selected, aligned one way. */
export const alignColumns =
  (alignment: Alignment): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    if (!lines) return false;
    if (dispatch) {
      const tr = state.tr;
      for (let row = 0; row < lines.height; row++) {
        for (let col = lines.left; col < lines.right; col++) {
          const pos = cellPosition(state.doc, lines.start, row, col);
          tr.setNodeMarkup(pos, null, { ...(state.doc.nodeAt(pos) as Node).attrs, alignment });
        }
      }
      dispatch(oneStep(tr));
    }
    return true;
  };

/* ---------- Colour ---------- */

/** What of a table a colour is given to: the rows selected, the columns
 *  selected, or the cells. */
export type ColourOf = "row" | "column" | "cell";

const own = (node: Node, name: "colour" | "column" = "colour"): TableColour | null => colourNamed(node.attrs[name] as string | null);

/** The colour the rows, the columns or the cells selected say themselves
 *  (a cell's own, not what its row or column gives it): null when they say
 *  none, and when they do not all say the same. */
export function colourOf(state: EditorState, of: ColourOf): TableColour | null {
  const lines = selectedLines(state);
  if (!lines) return null;
  const said = new Set<TableColour | null>();
  const header = lines.table.child(0);
  if (of === "column") for (let c = lines.left; c < lines.right; c++) said.add(own(header.child(c), "column"));
  else
    for (let r = lines.top; r < lines.bottom; r++) {
      const row = lines.table.child(r);
      if (of === "row") said.add(own(row));
      else for (let c = lines.left; c < lines.right; c++) said.add(own(row.child(c)));
    }
  return said.size === 1 ? [...said][0] : null;
}

/** The rows, the columns or the cells selected, in a colour, or in none
 *  (null). What is coloured shows the colour in all of it, whatever was
 *  said before: a row's cells say none of their own any more, nor do a
 *  column's, but where a row's colour would lie over the column's, there
 *  the cell says the column's itself. One step, the selection left where
 *  it is. False when nothing changes. */
export const setColour =
  (of: ColourOf, colour: TableColour | null): Command =>
  (state, dispatch) => {
    const lines = selectedLines(state);
    if (!lines) return false;
    let changed = false;
    const rows = children(lines.table).map((row, r) => {
      const inRows = r >= lines.top && r < lines.bottom;
      const ofRow = of === "row" && inRows ? colour : own(row);
      let touched = ofRow !== own(row);
      const cells = children(row).map((cell, c) => {
        const inColumns = c >= lines.left && c < lines.right;
        let mine = own(cell);
        let ofColumn = r === 0 ? own(cell, "column") : null;
        if (of === "row" && inRows) mine = null;
        else if (of === "column" && inColumns) {
          if (r === 0) ofColumn = colour;
          mine = ofRow ? colour : null;
        } else if (of === "cell" && inRows && inColumns) mine = colour;
        if (mine === own(cell) && (r > 0 || ofColumn === own(cell, "column"))) return cell;
        touched = true;
        return cell.type.create({ ...cell.attrs, colour: mine, ...(r === 0 ? { column: ofColumn } : {}) }, cell.content, cell.marks);
      });
      if (!touched) return row;
      changed = true;
      return row.type.create({ ...row.attrs, colour: ofRow }, cells, row.marks);
    });
    if (!changed) return false;
    if (dispatch) {
      // No cell changes size: the selection is where it was, position for
      // position.
      const tr = state.tr.replaceWith(lines.start, lines.start + lines.table.content.size, rows);
      dispatch(oneStep(tr.setSelection(state.selection.getBookmark().resolve(tr.doc))));
    }
    return true;
  };

/** Whether the table the selection is in is striped. */
export const isStriped = (state: EditorState): boolean => selectedLines(state)?.table.attrs.striped === true;

/** Something a table says of itself, said anew in one step: the table at
 *  `pos`, whatever is selected. False where no table is. */
const sayOfTable =
  (pos: number, said: (table: Node) => Record<string, unknown>): Command =>
  (state, dispatch) => {
    const table = state.doc.nodeAt(pos);
    if (!table || table.type.spec.tableRole !== "table") return false;
    dispatch?.(oneStep(state.tr.setNodeMarkup(pos, null, { ...table.attrs, ...said(table) })));
    return true;
  };

/** The table at `pos`, striped or not: the other of what it is. By where
 *  the table is, for what changes a table from beside it (a sheet's bar: a
 *  spare cell selected there is in no table). */
export const toggleStripesAt = (pos: number): Command => sayOfTable(pos, (table) => ({ striped: table.attrs.striped !== true }));

/** The same of the table the selection is in. */
export const toggleStripes: Command = (state, dispatch) => {
  const lines = selectedLines(state);
  return !!lines && toggleStripesAt(lines.start - 1)(state, dispatch);
};

/* ---------- Frozen ---------- */

/** What a sheet of a table keeps in view (tableColour.ts): its header row
 *  while it is scrolled down, its first column while it is scrolled
 *  sideways. The table's own word, so everyone's sheet of it does. */
export const frozenOf = (table: Node): FrozenSet => frozenSaid(table.attrs.frozen);

/** The table at `pos`, with its header row or its first column frozen or
 *  not: the other of what it is. */
export const toggleFrozenAt = (pos: number, of: Frozen): Command =>
  sayOfTable(pos, (table) => {
    const frozen = frozenOf(table);
    return { frozen: { ...frozen, [of]: !frozen[of] } };
  });
