// A table and the clipboard: cells in, cells out.
//
// IN. A paste while the selection is in a table never reaches the stock
// pastes (Milkdown's, and the app's own for text copied from a note,
// linkMark.ts): both replace the selection with whatever was copied, and
// ProseMirror fits blocks into a cell by cutting the row there, and a table
// into a table by cutting it in three. Here a clipboard is one of two things:
//
//   - a grid (cells from a spreadsheet, another table of this app, a table
//     on a web page, tab-separated text): it fills cells from the first
//     selected one (in a sheet, from a spare cell too: tableSpare.ts), and
//     the table grows by the rows and columns it lacks;
//   - anything else: text for the one cell, its blocks made lines. A
//     clipboard with no text at all (a picture's file) is not pasted.
//
// A table pasted into the note itself (the selection outside any table) is
// the stock pastes' to place. On its way in each of its columns is aligned
// one way, its header's: `pastedTables`.
//
// OUT. Selected cells are copied as a table other apps read (text/html) and
// as a markdown table (text/plain, and what a note of this app pastes from,
// so its links keep their files). The editor's copy asks `copiedCells`
// (clipboard.ts).
//
// Colour. A table's colours are the table's, not its text's: what is pasted
// into cells fills them and leaves the table looking as it did. Cells copied
// out say the colours they showed (their own, their rows', their columns',
// the stripes), so pasted as a table of their own they look as they did.

import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewOptionsCtx, parserCtx, serializerCtx } from "@milkdown/kit/core";
import { closeHistory } from "@milkdown/kit/prose/history";
import { DOMSerializer, Fragment, Slice, type Node, type Schema } from "@milkdown/kit/prose/model";
import { TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { CellSelection, TableMap } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $pasteRule } from "@milkdown/kit/utils";
import { uncommented } from "./criticMark";
import { clipboardOf, linkContextCtx, pastedNote } from "./linkMark";
import { growTable } from "./tableCells";
import { cellPosition, typingCell, type Alignment } from "./tableCommands";
import { spareOf } from "./tableSpare";

/* ---------- Tab-separated text ---------- */

/** Rows of cells from tab-separated text, as spreadsheets write it: a cell
 *  that holds a tab, a line break or a quote is in quotes, a quote in it
 *  doubled. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const end = text.length;
  for (;;) {
    let cell = "";
    if (text[i] === '"' && closes(text, i)) {
      for (i++; i < end; i++) {
        if (text[i] !== '"') cell += text[i];
        else if (text[i + 1] === '"') cell += text[++i];
        else break;
      }
      i++;
    } else {
      const from = i;
      while (i < end && text[i] !== "\t" && text[i] !== "\n" && text[i] !== "\r") i++;
      cell = text.slice(from, i);
    }
    row.push(cell);
    if (text[i] === "\t") {
      i++;
      continue;
    }
    rows.push(row);
    row = [];
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    if (i >= end) return rows;
  }
}

/** Whether the quote at `at` opens a quoted cell: one that closes, and has
 *  the cell's end right after it. */
function closes(text: string, at: number): boolean {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] !== '"') continue;
    if (text[i + 1] === '"') i++;
    else return i + 1 === text.length || "\t\r\n".includes(text[i + 1]);
  }
  return false;
}

/* ---------- What a clipboard holds ---------- */

type Grid = Fragment[][];

/** What blocks hold, as a cell holds it: their text as lines. */
function lines(schema: Schema, content: Fragment): Fragment {
  const found: Node[][] = [[]];
  const current = () => found[found.length - 1];
  const visit = (node: Node) => {
    if (node.type.name === "hardbreak") found.push([]);
    else if (node.isText && node.text?.includes("\n")) {
      // A code block's text: its own lines.
      node.text.split("\n").forEach((line, i) => {
        if (i > 0) found.push([]);
        if (line) current().push(schema.text(line, node.marks));
      });
    } else if (node.isInline) current().push(node);
    else {
      if (node.isTextblock) found.push([]);
      node.forEach(visit);
      if (node.isTextblock) found.push([]);
    }
  };
  content.forEach(visit);
  const kept = found.filter((line) => line.length > 0);
  const breakNode = schema.nodes.hardbreak;
  return Fragment.from(kept.flatMap((line, i) => (i > 0 ? [breakNode.create(), ...line] : line)));
}

/** A table's cells, each where it starts; a cell a merged one covers is
 *  empty. */
function gridOf(schema: Schema, table: Node): Grid {
  const grid: Grid = [];
  const covered = new Set<string>();
  table.forEach((row) => {
    if (row.childCount === 0) return; // the row a header-only table is given
    const r = grid.length;
    const cells: Fragment[] = [];
    let c = 0;
    row.forEach((cell) => {
      while (covered.has(`${r},${c}`)) c++;
      const across = Number(cell.attrs.colspan) || 1;
      const down = Number(cell.attrs.rowspan) || 1;
      cells[c] = lines(schema, cell.content);
      for (let dr = 0; dr < down; dr++) for (let dc = 0; dc < across; dc++) covered.add(`${r + dr},${c + dc}`);
      c += across;
    });
    grid.push(cells);
  });
  const width = Math.max(0, ...grid.map((row) => row.length));
  return grid.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? Fragment.empty));
}

/** The one table that is all this content holds, if that is what it is. */
function onlyTable(content: Fragment): Node | null {
  let table: Node | null = null;
  for (let i = 0; i < content.childCount; i++) {
    const node = content.child(i);
    if (node.type.name === "paragraph" && node.content.size === 0) continue;
    if (node.type.spec.tableRole !== "table" || table) return null;
    table = node;
  }
  return table;
}

/** A clipboard as a grid of cells; one cell when it is not a table. Null
 *  when it holds nothing a cell could. */
function clipboardGrid(ctx: Ctx, schema: Schema, data: DataTransfer, slice: Slice): Grid | null {
  const text = data.getData("text/plain");
  const html = data.getData("text/html");
  let content: Fragment;
  const note = pastedNote(ctx, data);
  if (note) content = note.content;
  else if (html) content = slice.content;
  else if (text.includes("\t")) {
    return parseTsv(text).map((row) =>
      row.map((cell) => lines(schema, cell ? Fragment.from(schema.text(cell)) : Fragment.empty)),
    );
  } else if (text) content = ctx.get(parserCtx)(text).content;
  else return null;
  const table = onlyTable(content);
  return table ? gridOf(schema, table) : [[lines(schema, content)]];
}

/* ---------- Paste ---------- */

/** The cells of `grid` put into the table from one cell on, which grows to
 *  hold them; the cells then selected. */
function fill(tr: Transaction, start: number, top: number, left: number, grid: Grid): void {
  const width = grid[0].length;
  growTable(tr, start, top + grid.length, left + width);
  // Last cell first: a cell's new text moves only what comes after it.
  for (let r = grid.length - 1; r >= 0; r--) {
    for (let c = width - 1; c >= 0; c--) {
      const pos = cellPosition(tr.doc, start, top + r, left + c);
      const cell = tr.doc.nodeAt(pos);
      if (cell) tr.replaceWith(pos + 2, pos + cell.nodeSize - 2, grid[r][c]);
    }
  }
  tr.setSelection(
    CellSelection.create(
      tr.doc,
      cellPosition(tr.doc, start, top, left),
      cellPosition(tr.doc, start, top + grid.length - 1, left + width - 1),
    ),
  );
}

function pasteInTable(ctx: Ctx, view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  const { state } = view;
  const selection = state.selection;
  const data = event.clipboardData;
  if (!view.editable || !data) return false;
  const $typing = typingCell(selection);
  const $cell = selection instanceof CellSelection ? selection.$anchorCell : $typing;
  // A spare cell of a sheet (tableSpare.ts): the grid fills from there, as
  // from any cell, and the table grows to it.
  const spare = spareOf(state);
  if (!$cell && !spare) return false;
  const grid = clipboardGrid(ctx, state.schema, data, slice);
  // Nothing a cell could hold (a picture's file): nothing happens. The stock
  // paste would cut the table in two to put it between.
  if (!grid) return true;
  const tr = closeHistory(state.tr);
  if ($typing && grid.length === 1 && grid[0].length === 1) {
    // Text, where the caret is.
    tr.replaceWith(selection.from, selection.to, grid[0][0]);
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(selection.to, 1)));
  } else if (grid.length > 0 && grid[0].length > 0) {
    if (spare) fill(tr, spare.table + 1, spare.row, spare.col, grid);
    else if ($cell) {
      const start = $cell.start(-1);
      const map = TableMap.get($cell.node(-1));
      const rect =
        selection instanceof CellSelection
          ? map.rectBetween(selection.$anchorCell.pos - start, selection.$headCell.pos - start)
          : map.findCell($cell.pos - start);
      fill(tr, start, rect.top, rect.left, grid);
    }
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** .config() entry, used AFTER configureNotePaste: the view's own paste,
 *  so asked before any plugin's, and wrapped around that one's, so asked
 *  before it too. */
export function configureTablePaste(ctx: Ctx) {
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view: EditorView, event: ClipboardEvent, slice: Slice) =>
      pasteInTable(ctx, view, event, slice) || prev.handlePaste?.(view, event, slice) === true,
  }));
}

/* ---------- A table pasted into the note ---------- */

// A column of a markdown table is aligned one way, said once, under its
// header. Another app's table says it cell by cell, and in any way CSS has.
// Nothing looks at a table's cells again once it is in the note (what makes
// and changes cells here keeps a column whole: tableCommands.ts), so a
// pasted table is made a note's table as it comes in.

/** An alignment as one of the three a column can have; a column the
 *  markdown says nothing about stays that. */
const aligned = (value: unknown): Alignment | null =>
  value == null ? null : value === "center" || value === "right" ? value : value === "end" ? "right" : "left";

/** A table with every cell aligned as its column's header is. */
function alignedTable(table: Node): Node {
  const columns: (Alignment | null)[] = [];
  table.firstChild?.forEach((cell) => columns.push(aligned(cell.attrs.alignment)));
  let changed = false;
  const rows: Node[] = [];
  table.forEach((row) => {
    let rowChanged = false;
    const cells: Node[] = [];
    row.forEach((cell, _offset, col) => {
      const alignment = col < columns.length ? columns[col] : "left";
      if (cell.attrs.alignment === alignment) return void cells.push(cell);
      rowChanged = true;
      cells.push(cell.type.create({ ...cell.attrs, alignment }, cell.content, cell.marks));
    });
    rows.push(rowChanged ? row.type.create(row.attrs, cells, row.marks) : row);
    changed ||= rowChanged;
  });
  return changed ? table.type.create(table.attrs, rows, table.marks) : table;
}

/** Every table in `content`, also one inside a quote or a list, put through
 *  `change`; `content` itself when none changed. */
function withTables(content: Fragment, change: (table: Node) => Node): Fragment {
  let changed = false;
  const nodes: Node[] = [];
  content.forEach((node) => {
    let next = node;
    if (node.type.spec.tableRole === "table") next = change(node);
    else if (node.isBlock && !node.isTextblock && node.childCount > 0) {
      const inner = withTables(node.content, change);
      if (inner !== node.content) next = node.copy(inner);
    }
    changed ||= next !== node;
    nodes.push(next);
  });
  return changed ? Fragment.fromArray(nodes) : content;
}

/** Tables pasted or dropped into the note: each column aligned one way.
 *  After the preset's own rule, which gives a table that came without one
 *  its header row. */
export const pastedTables = $pasteRule(() => ({
  priority: 40,
  run: (slice) => {
    const content = withTables(slice.content, alignedTable);
    return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
  },
}));

/* ---------- Copy ---------- */

export type CopiedCells = {
  /** What the cells are as a document, for the markdown. */
  doc: Node;
  /** The same as a table for other apps; null for one cell, which is text. */
  html: string | null;
};

/** What selected cells put on a clipboard; null when no cells are. The
 *  markdown's first row is its header, as a table's must be. */
export function copiedCells(state: EditorState): CopiedCells | null {
  const selection = state.selection;
  if (!(selection instanceof CellSelection)) return null;
  const schema = state.schema;
  const start = selection.$anchorCell.start(-1);
  const table = selection.$anchorCell.node(-1);
  const map = TableMap.get(table);
  const rect = map.rectBetween(selection.$anchorCell.pos - start, selection.$headCell.pos - start);
  const cellAt = (row: number, col: number) => table.nodeAt(map.map[row * map.width + col]) as Node;
  if (rect.bottom - rect.top === 1 && rect.right - rect.left === 1) {
    return { doc: schema.topNodeType.create(null, cellAt(rect.top, rect.left).content), html: null };
  }
  const { table_header_row, table_row, table_header, table_cell } = schema.nodes;
  const rows: Node[] = [];
  const element = document.createElement("table");
  const body = element.appendChild(document.createElement("tbody"));
  const toDom = DOMSerializer.fromSchema(schema);
  for (let row = rect.top; row < rect.bottom; row++) {
    const first = row === rect.top;
    const cells: Node[] = [];
    const tr = body.appendChild(document.createElement("tr"));
    for (let col = rect.left; col < rect.right; col++) {
      const cell = cellAt(row, col);
      // The copy's first row is its header row, which says its columns'
      // colours as the table's own header row said them.
      const attrs = first ? { ...cell.attrs, column: cellAt(0, col).attrs.column } : cell.attrs;
      cells.push((first ? table_header : table_cell).create(attrs, cell.content));
      const td = tr.appendChild(document.createElement(cell.type === table_header ? "th" : "td"));
      if (cell.attrs.alignment && cell.attrs.alignment !== "left") td.style.textAlign = cell.attrs.alignment;
      if (cell.firstChild) td.appendChild(toDom.serializeFragment(uncommented(cell.firstChild.content)));
    }
    rows.push((first ? table_header_row : table_row).create({ colour: table.child(row).attrs.colour }, cells));
  }
  return {
    doc: schema.topNodeType.create(null, table.type.create({ striped: table.attrs.striped }, rows)),
    html: `<meta charset="utf-8">${element.outerHTML}`,
  };
}

/* ---------- A whole table, for another app ---------- */

const quoted = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

/** A table as the text the menu's "Copy table as" puts on the clipboard:
 *  the note's own markdown, or CSV (a line break in a cell is one in its
 *  field; marks are left out). */
export function tableAs(ctx: Ctx, table: Node, format: "markdown" | "csv"): string {
  if (format === "csv") {
    const rows: string[] = [];
    table.forEach((row) => {
      const fields: string[] = [];
      row.forEach((cell) => fields.push(quoted(cell.textBetween(0, cell.content.size, "\n", "\n"))));
      rows.push(fields.join(","));
    });
    return rows.join("\n");
  }
  const markdown = ctx.get(serializerCtx)(table.type.schema.topNodeType.create(null, table));
  return clipboardOf(markdown, ctx.get(linkContextCtx.key)).text.trim();
}
