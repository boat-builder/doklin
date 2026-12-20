// A table opened as a sheet: the Mac's editor and the browser's.
//
// A sheet is not a second table and not a second editor. It is the note's
// own editor showing ONE of the note's tables and nothing else, laid out as
// a spreadsheet lays cells out: every row a box of its own with set column
// widths (so the browser lays out and paints only the rows in view), one
// line a cell, and the header row and the first column kept in view where
// the table says they are frozen (tableColour.ts; neither is unless it
// does). What is typed in a sheet is typed in the note, so undo, saving,
// links, mentions and history need nothing of their own.
//
// What is here:
//
// - Which tables are open as sheets and which one is shown, as plugin
//   state. A table is followed through every change made here by its
//   position; when that is gone (the note came back from disk, the table
//   was cut and pasted) it is found again by what a width's record finds it
//   by (tableWidths.ts): its header row, and which of the tables with that
//   header row it is. The host hears what became of each (`SheetHost`).
// - The sheet's layout, as classes: on the editor while one is shown, on
//   the table (and on what the table is inside, where it is in a quote or
//   a list; the table's also say what of it is frozen), and on the one cell
//   that shows all it holds. The styles are
//   styles/sheet.css's. The row numbers, the strip across the top and what
//   they do are the frame's (tableSheetFrame.ts), a layer over the editor.
// - A sheet's manners with the pointer (a click selects a cell, a second
//   one types in it) and the rule that the selection stays in the sheet:
//   in its table, or on one of the spare cells it shows past the table
//   (tableSpare.ts), which only a sheet has. Its keys are with the table's
//   other keys (tableCells.ts), which ask here whether a sheet is shown.
// - Widths. A column is as wide in a sheet as in the note, at the sheet's
//   smaller text: a width saved for the note is drawn `SHEET_SCALE` of it.
//   A column with no width is given the room its cells need, for as long
//   as the sheet is shown; Fit columns makes that the column's width.
//
// Nothing here is saved: whether a table is open as a sheet lasts as long
// as its tab.

import { editorStateOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import type { Node, ResolvedPos } from "@milkdown/kit/prose/model";
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type SelectionBookmark,
  type Transaction,
} from "@milkdown/kit/prose/state";
import { CellSelection, TableMap, cellAround, columnResizingPluginKey } from "@milkdown/kit/prose/tables";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { holdSelection, paneOf, portOf } from "./panePlace";
import type { SheetTools } from "./sheetTools";
import type { FrozenSet } from "./tableColour";
import { cellPosition, frozenOf, selectedLines, setColumnWidths, typingCell } from "./tableCommands";
import { SpareCell, gridSelection, nearestCell, spareGrid, spareOf } from "./tableSpare";
import { tablesOf, type TableIdentity } from "./tableWidths";
import { eachNoteBlock } from "./viewSections";

/* ---------- What the host and the editor say to each other ---------- */

/** Which table of a note a sheet shows. */
export type SheetTable = TableIdentity;

/** A sheet the host has open on this note. */
export type OpenSheet = { id: string; table: SheetTable };

/** What the host has open, and which of them is in front (none: the note). */
export type SheetsAsked = { open: OpenSheet[]; shown: string | null; wrap: boolean };

/** What became of a sheet's table. A table changed here is still the
 *  sheet's: `table` is what it is recognised by now. */
export type SheetFacts = {
  id: string;
  found: boolean;
  table: SheetTable;
  /** The heading the table is under, "" for none. */
  heading: string;
  /** Rows under the header, and columns. */
  rows: number;
  columns: number;
};

/** Of the cells selected in the sheet shown: how many hold something, and
 *  what the numbers among them come to. Null unless several are selected. */
export type SheetSummary = { count: number; numbers: number; sum: number; average: number };

export type SheetReport = { sheets: SheetFacts[]; summary: SheetSummary | null };

/** The editor's side of a host that keeps sheets. All of it is read when it
 *  is needed, so a pane that gains or loses its note needs no new editor. */
export type SheetHost = {
  /** What is open when the editor is made. */
  asked: () => SheetsAsked;
  /** What became of the open sheets, whenever that changes. */
  report: (report: SheetReport) => void;
  /** A table of the note was asked for as a sheet; null where this view
   *  opens none (the other pane of a split). */
  open: (() => ((table: SheetTable, heading: string) => void) | null);
  /** Where a sheet this host opens is shown: in a tab of its own beside
   *  the note's, or here, in the note's place. What offers one says which
   *  (`sheetOffer`). */
  opens: "tab" | "here";
  /** From the sheet shown, back to the note: asked for by a key, with the
   *  note's selection already put on the cells selected here
   *  (`returnToTable`). */
  leave: () => void;
  /** What the tools of the sheet shown show (sheetTools.ts), whenever that
   *  changes; null while the note is shown. Only a host with a bar that
   *  draws them has this. */
  tools?: (tools: SheetTools | null) => void;
};

/* ---------- State ---------- */

type Tracked = OpenSheet & {
  /** Where the table is, as the position before it; -1 while there is none. */
  pos: number;
  /** The selection the sheet was left with. */
  left: SelectionBookmark | null;
};

type SheetState = {
  open: Tracked[];
  shown: string | null;
  wrap: boolean;
  /** The note's own selection while a sheet is shown: where its tab comes
   *  back to. */
  note: SelectionBookmark | null;
  /** The rows in and around the ones in view, kept by the frame while a
   *  sheet is shown: of a selection too big to mark whole, the cells in
   *  these rows are the ones marked (tableCells.ts). */
  near: Rows | null;
  /** How far the cell that shows all it holds lies under a frozen first
   *  column, in pixels, as the frame last measured it: the cell is cut off
   *  there. */
  under: number;
};

/** Rows of a table: `from` up to `to`. */
export type Rows = { from: number; to: number };

const NONE: SheetState = { open: [], shown: null, wrap: false, note: null, near: null, under: 0 };

export const sheetKey = new PluginKey<SheetState>("doklin-table-sheet");

type Meta = { state: SheetState };

const isTable = (node: Node | null | undefined): node is Node => !!node && node.type.spec.tableRole === "table";
const sameTable = (a: SheetTable, b: SheetTable) => a.signature === b.signature && a.nth === b.nth;

/** Each sheet's table, found: where it was when that is still a table,
 *  otherwise the table recognised as it. */
function locate(doc: Node, sheets: Tracked[]): Tracked[] {
  if (sheets.length === 0) return sheets;
  const tables = tablesOf(doc);
  return sheets.map((sheet) => {
    const found =
      (sheet.pos >= 0 ? tables.find((t) => t.pos === sheet.pos) : undefined) ??
      tables.find((t) => sameTable(t.identity, sheet.table));
    return found ? { ...sheet, pos: found.pos, table: found.identity } : { ...sheet, pos: -1, left: null };
  });
}

function followed(value: SheetState, tr: Transaction, doc: Node): SheetState {
  if (!tr.docChanged || (value.open.length === 0 && !value.note)) return value;
  const open = value.open.map((sheet): Tracked => {
    let pos = -1;
    if (sheet.pos >= 0) {
      // The table as a whole stays put through a change inside it, and
      // moves with what is put in front of it. Rewritten in place (a paste
      // over it), it is whatever table stands where it stood.
      const after = tr.mapping.mapResult(sheet.pos, 1);
      if (!after.deleted && isTable(doc.nodeAt(after.pos))) pos = after.pos;
      else if (after.deleted) {
        const before = tr.mapping.map(sheet.pos, -1);
        if (isTable(doc.nodeAt(before))) pos = before;
      }
    }
    return { ...sheet, pos, left: pos >= 0 ? (sheet.left?.map(tr.mapping) ?? null) : null };
  });
  return { ...value, open: locate(doc, open), note: value.note?.map(tr.mapping) ?? null };
}

/* ---------- Asking ---------- */

/** The sheet shown and its table, or null: the note is shown, or the
 *  sheet's table is gone. `frozen`: what the table says the sheet keeps in
 *  view. */
export function sheetOf(
  state: EditorState,
): { id: string; pos: number; table: Node; start: number; wrap: boolean; frozen: FrozenSet } | null {
  const value = sheetKey.getState(state);
  if (!value?.shown) return null;
  const sheet = value.open.find((s) => s.id === value.shown);
  const table = sheet && sheet.pos >= 0 ? state.doc.nodeAt(sheet.pos) : null;
  return sheet && isTable(table)
    ? { id: sheet.id, pos: sheet.pos, table, start: sheet.pos + 1, wrap: value.wrap, frozen: frozenOf(table) }
    : null;
}

/** Whether a sheet is what the editor shows (its table found or not). */
export const sheetShown = (state: EditorState): boolean => !!sheetKey.getState(state)?.shown;

/** How many rows from its top a sheet is taken to show before its frame
 *  has said which are in view. */
const ROWS_AT_FIRST = 120;

/** The rows in and around the ones a sheet has in view; null in the note,
 *  where nothing says. */
export const rowsNear = (state: EditorState): Rows | null => {
  const value = sheetKey.getState(state);
  return value?.shown ? (value.near ?? { from: 0, to: ROWS_AT_FIRST }) : null;
};

const inside = (selection: Selection, pos: number, table: Node) =>
  selection.from > pos && selection.to < pos + table.nodeSize;

/** Whether a selection is one a sheet of the table at `pos` can have: in
 *  the table, or one of the spare cells around it. */
const within = (selection: Selection, pos: number, table: Node) =>
  selection instanceof SpareCell ? selection.table === pos : inside(selection, pos, table);

/** The first cell under the header, selected; the header's first where
 *  there is no row. */
function firstCell(doc: Node, pos: number, table: Node): Selection {
  const map = TableMap.get(table);
  return new CellSelection(doc.resolve(cellPosition(doc, pos + 1, map.height > 1 ? 1 : 0, 0)));
}

/** A selection for a sheet: the cells selected as they are, a caret as
 *  its cell. */
function asCells(selection: Selection): Selection {
  const $cell = typingCell(selection);
  return $cell ? new CellSelection($cell) : selection;
}

function resolved(bookmark: SelectionBookmark | null, doc: Node): Selection | null {
  try {
    return bookmark?.resolve(doc) ?? null;
  } catch {
    return null;
  }
}

/** The host's sheets, taken up: the tables found, and the selection where
 *  the view in front has it. Going to a sheet, that is the cell the caret
 *  was in when it is one of the sheet's, or where the sheet was left;
 *  going back to the note, where the note was left. */
export function askSheets(view: EditorView, asked: SheetsAsked): void {
  const state = view.state;
  const was = sheetKey.getState(state);
  if (!was) return;
  const same =
    was.shown === asked.shown &&
    was.wrap === asked.wrap &&
    was.open.length === asked.open.length &&
    was.open.every((sheet, i) => sheet.id === asked.open[i].id);
  if (same) return;
  const open = locate(
    state.doc,
    asked.open.map((sheet) => {
      const known = was.open.find((s) => s.id === sheet.id);
      return known ?? { ...sheet, pos: -1, left: null };
    }),
  );
  const tr = state.tr.setMeta("addToHistory", false);
  let note = was.note;
  let selection: Selection | null = null;
  const from = was.open.find((s) => s.id === was.shown);
  const next = open.find((s) => s.id === asked.shown);
  if (was.shown !== asked.shown) {
    // What is left remembers where it was.
    if (from && from.pos >= 0) {
      const at = open.findIndex((s) => s.id === from.id);
      if (at >= 0) open[at] = { ...open[at], left: state.selection.getBookmark() };
    } else if (!was.shown) note = state.selection.getBookmark();
    const table = next && next.pos >= 0 ? state.doc.nodeAt(next.pos) : null;
    if (next && isTable(table)) {
      const here = inside(state.selection, next.pos, table) ? state.selection : resolved(next.left, state.doc);
      selection = here && within(here, next.pos, table) ? asCells(here) : firstCell(state.doc, next.pos, table);
    } else if (!asked.shown) {
      selection = resolved(note, state.doc);
      note = null;
    }
    // A column's edge under the pointer is the note's to drag, not a
    // sheet's (its own are in its strip): none is left lit.
    if ((columnResizingPluginKey.getState(state)?.activeHandle ?? -1) > -1) tr.setMeta(columnResizingPluginKey, { setHandle: -1 });
  }
  if (selection && !selection.eq(state.selection)) tr.setSelection(selection);
  // What the frame measured stands while the same sheet is shown.
  const kept = was.shown === asked.shown;
  const value: SheetState = { open, shown: asked.shown, wrap: asked.wrap, note, near: kept ? was.near : null, under: kept ? was.under : 0 };
  view.dispatch(tr.setMeta(sheetKey, { state: value } satisfies Meta));
}

/** The note's selection, put on what is selected in the sheet shown: going
 *  back to the note then goes to the sheet's table, not to where the note
 *  was left. */
export function returnToTable(view: EditorView): void {
  const state = view.state;
  const value = sheetKey.getState(state);
  if (!value || !sheetOf(state)) return;
  // The note has no spare cells: from one, the cell of the table nearest it.
  const spare = spareOf(state);
  const note = (spare ? nearestCell(state.doc, spare) : state.selection).getBookmark();
  view.dispatch(state.tr.setMeta("addToHistory", false).setMeta(sheetKey, { state: { ...value, note } } satisfies Meta));
}

/** What the frame measured of the page: which rows are in and around the
 *  ones in view, and how far the cell that shows all it holds lies under
 *  a frozen first column. The second is said to that one cell, as part of how
 *  it looks: a property on anything above the rows would have every cell
 *  styled again each time the sheet scrolls sideways. */
export function setMeasured(view: EditorView, measured: { near: Rows; under: number }): void {
  const value = sheetKey.getState(view.state);
  if (!value?.shown) return;
  const { near, under } = measured;
  if (value.near && value.near.from === near.from && value.near.to === near.to && value.under === under) return;
  view.dispatch(view.state.tr.setMeta("addToHistory", false).setMeta(sheetKey, { state: { ...value, near, under } } satisfies Meta));
}

/* ---------- What the host hears ---------- */

/** The heading a table is under: the last one before it in the note,
 *  among the note's own blocks (through a part or a view's sections). */
function headingAbove(doc: Node, pos: number): string {
  let heading = "";
  eachNoteBlock(doc, (block, at) => {
    if (at + block.nodeSize > pos) return false;
    if (block.type.name === "heading") heading = block.textContent.trim();
  });
  return heading;
}

/** What a cell says, as a number: "1,200", "12.5", "-3", "40%" and "$9"
 *  are numbers; "12 Dec", "2 days" and "v2" are not. */
export function cellNumber(text: string): number | null {
  const m = /^([-+]?)\s*(?:[$€£¥₹]\s*)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(?:%|[$€£¥₹])?$/.exec(text.trim());
  if (!m) return null;
  const value = Number(m[2].replace(/,/g, "") + (m[3] ?? ""));
  return Number.isFinite(value) ? (m[1] === "-" ? -value : value) : null;
}

function summaryOf(state: EditorState): SheetSummary | null {
  const selection = state.selection;
  if (!sheetOf(state) || !(selection instanceof CellSelection) || selection.$anchorCell.pos === selection.$headCell.pos) return null;
  let count = 0;
  let numbers = 0;
  let sum = 0;
  // Row by row: the selection's own walk looks every cell up from the
  // table's first row, which at a thousand rows is a million steps.
  const table = selection.$anchorCell.node(-1);
  const start = selection.$anchorCell.start(-1);
  const rect = TableMap.get(table).rectBetween(selection.$anchorCell.pos - start, selection.$headCell.pos - start);
  for (let r = rect.top; r < rect.bottom; r++) {
    const row = table.child(r);
    for (let c = rect.left; c < Math.min(rect.right, row.childCount); c++) {
      const text = row.child(c).textContent.trim();
      if (!text) continue;
      count++;
      const n = cellNumber(text);
      if (n === null) continue;
      numbers++;
      sum += n;
    }
  }
  return { count, numbers, sum, average: numbers > 0 ? sum / numbers : 0 };
}

/** What became of each open sheet, and the summary of the one shown. */
export function sheetReport(state: EditorState): SheetReport {
  const value = sheetKey.getState(state) ?? NONE;
  const sheets = value.open.map((sheet): SheetFacts => {
    const table = sheet.pos >= 0 ? state.doc.nodeAt(sheet.pos) : null;
    if (!isTable(table)) return { id: sheet.id, found: false, table: sheet.table, heading: "", rows: 0, columns: 0 };
    const map = TableMap.get(table);
    return {
      id: sheet.id,
      found: true,
      table: sheet.table,
      heading: headingAbove(state.doc, sheet.pos),
      rows: map.height - 1,
      columns: map.width,
    };
  });
  return { sheets, summary: summaryOf(state) };
}

/** The table the selection is in, as a sheet would be asked for it. */
export function tableToOpen(state: EditorState): { table: SheetTable; heading: string; pos: number } | null {
  const lines = selectedLines(state);
  return lines ? tableAt(state, lines.start - 1) : null;
}

/** The table at `pos`, as a sheet would be asked for it. */
export function tableAt(state: EditorState, pos: number): { table: SheetTable; heading: string; pos: number } | null {
  const found = tablesOf(state.doc).find((t) => t.pos === pos);
  return found ? { table: found.identity, heading: headingAbove(state.doc, pos), pos } : null;
}

/** Where the table recognised as `table` is, or -1. */
export const findTable = (state: EditorState, table: SheetTable): number =>
  tablesOf(state.doc).find((t) => sameTable(t.identity, table))?.pos ?? -1;

/* ---------- Widths ---------- */

/** A sheet's text beside the note's table's: 13px to 16px. A saved width
 *  is the note's, and is drawn this much of itself in a sheet, so a column
 *  holds as many words in one as in the other. */
export const SHEET_SCALE = 13 / 16;

/** The narrowest and the widest a column is made by fitting it, and the
 *  narrowest it can be dragged, in a sheet's own pixels. */
export const FIT_MIN = 48;
export const FIT_MAX = 420;
export const DRAG_MIN = 32;

/** The widths the note's columns were given, 0 for a column with none. */
export function savedWidths(table: Node): number[] {
  const map = TableMap.get(table);
  const widths = new Array<number>(map.width).fill(0);
  const header = table.firstChild;
  if (!header) return widths;
  let col = 0;
  header.forEach((cell) => {
    const colwidth = cell.attrs.colwidth as number[] | null | undefined;
    for (let i = 0; i < (cell.attrs.colspan as number); i++, col++) {
      const w = colwidth?.[i];
      if (typeof w === "number" && w > 0 && col < widths.length) widths[col] = w;
    }
  });
  return widths;
}

/** Columns of the sheet's table given widths, each in the sheet's pixels:
 *  one step to undo. The widths are the table's, so the note draws them
 *  too. */
export const setSheetWidths =
  (widths: Map<number, number>): Command =>
  (state, dispatch) => {
    const sheet = sheetOf(state);
    if (!sheet) return false;
    const noted = new Map([...widths].map(([col, width]) => [col, Math.max(1, Math.round(width / SHEET_SCALE))]));
    return setColumnWidths(sheet.pos, noted)(state, dispatch);
  };

/* ---------- How a sheet looks ---------- */

/** The cell that shows all it holds: the one selected alone, or the one
 *  typed in. */
export function openCell(state: EditorState): { $cell: ResolvedPos; typing: boolean } | null {
  const selection = state.selection;
  if (selection instanceof CellSelection) {
    return selection.$anchorCell.pos === selection.$headCell.pos ? { $cell: selection.$anchorCell, typing: false } : null;
  }
  const $cell = typingCell(selection);
  return $cell ? { $cell, typing: true } : null;
}

function looks(state: EditorState): DecorationSet | null {
  const sheet = sheetOf(state);
  if (!sheet) return null;
  const { pos, table, wrap, frozen } = sheet;
  const classes = ["dk-sheet", wrap && "dk-sheet-wrap", frozen.header && "dk-sheet-frozen-header", frozen.column && "dk-sheet-frozen-column"];
  const decorations = [Decoration.node(pos, pos + table.nodeSize, { class: classes.filter(Boolean).join(" ") })];
  // What the table is inside, where it is inside something.
  const $table = state.doc.resolve(pos);
  for (let depth = $table.depth; depth > 0; depth--) {
    decorations.push(Decoration.node($table.before(depth), $table.after(depth), { class: "dk-sheet-around" }));
  }
  const open = openCell(state);
  if (open && inside(state.selection, pos, table)) {
    const { $cell, typing } = open;
    const cell = $cell.nodeAfter as Node;
    const row = $cell.before();
    const under = sheetKey.getState(state)?.under ?? 0;
    decorations.push(
      Decoration.node(row, row + $cell.parent.nodeSize, { class: "dk-sheet-open-row" }),
      Decoration.node($cell.pos, $cell.pos + cell.nodeSize, {
        class: typing ? "dk-sheet-open dk-sheet-typing" : "dk-sheet-open",
        ...(under > 0 && !wrap ? { style: `--dk-sheet-under: ${under}px` } : {}),
      }),
    );
  }
  // A spare cell selected beside one of the table's rows is that row's to
  // outline: the row is told which of its spare cells it is. One under the
  // table is the frame's.
  const spare = spareOf(state);
  if (spare && spare.table === pos && spare.row < table.childCount) {
    let row = pos + 1;
    for (let i = 0; i < spare.row; i++) row += table.child(i).nodeSize;
    const cells = table.child(spare.row);
    decorations.push(
      Decoration.node(row, row + cells.nodeSize, {
        class: "dk-sheet-spare-row",
        style: `--dk-sheet-spare-at: ${spare.col - cells.childCount}`,
      }),
    );
  }
  return DecorationSet.create(state.doc, decorations);
}

/* ---------- The pointer ---------- */

/** The cell an element of the page is, or is in. */
function cellOf(view: EditorView, target: EventTarget | null): ResolvedPos | null {
  const el = target instanceof Element ? target.closest("td, th") : null;
  if (!el || !view.dom.contains(el)) return null;
  try {
    return cellAround(view.state.doc.resolve(view.posAtDOM(el, 0)));
  } catch {
    return null;
  }
}

/** The keys given to the editor. One that cannot be changed takes them
 *  too while it shows a sheet (the arrows walk its cells, and Copy copies
 *  them), which the editor's own focusing leaves out. */
export function focusSheet(view: EditorView): void {
  if (view.editable || !sheetShown(view.state)) view.focus();
  else if (document.activeElement !== view.dom) view.dom.focus({ preventScroll: true });
}

const linkUnder = (view: EditorView, target: EventTarget | null): boolean => {
  const link = target instanceof Element ? target.closest("a[href]") : null;
  return !!link && view.dom.contains(link);
};

// A press in a sheet selects the cell under it and a drag from there the
// cells it crosses, with Shift the cells from where the selection started.
// The second press of a double-click puts a caret where it falls. In the
// cell being typed in a press is the text's own: a caret, a word, letters
// dragged across. So is a press on a link with the key that opens one in a
// tab of its own (linkOpen.ts), here as in the note. True when the press
// was taken as a selection.
function press(view: EditorView, event: MouseEvent): boolean {
  const sheet = sheetOf(view.state);
  if (!sheet) return false;
  if (event.button !== 0) return false;
  if ((event.metaKey || event.ctrlKey) && linkUnder(view, event.target)) return false;
  const $cell = cellOf(view, event.target);
  if (!$cell || $cell.before(-1) !== sheet.pos) return pressSpare(view, event);
  const state = view.state;
  const typing = typingCell(state.selection);
  if (typing && typing.pos === $cell.pos) return false;
  event.preventDefault();
  focusSheet(view);
  if (event.detail >= 2 && !event.shiftKey) {
    if (!view.editable) return true;
    const cell = $cell.nodeAfter as Node;
    const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
    const from = $cell.pos + 2;
    const to = $cell.pos + cell.nodeSize - 2;
    const at = Math.min(Math.max(found ? found.pos : to, from), to);
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at)));
    return true;
  }
  const started = state.selection instanceof CellSelection ? state.selection.$anchorCell : typing;
  const anchor = (event.shiftKey && started && started.before(-1) === sheet.pos ? started : $cell).pos;
  const select = ($head: ResolvedPos) => {
    const now = view.state;
    const next = new CellSelection(now.doc.resolve(anchor), $head);
    if (!next.eq(now.selection)) view.dispatch(now.tr.setSelection(next));
  };
  select($cell);
  const move = (e: MouseEvent) => {
    if (e.buttons === 0) return done();
    const $head = cellOf(view, document.elementFromPoint(e.clientX, e.clientY));
    if ($head && $head.before(-1) === sheet.pos) select($head);
  };
  const done = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", done);
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", done);
  return true;
}

/** A press past the table's cells: on a spare cell it selects that cell,
 *  and nowhere there does it put a caret. The frame's too, for the spare
 *  rows it draws outside the editor (tableSheetFrame.ts). True when the
 *  press selected a cell. */
export function pressSpare(view: EditorView, event: MouseEvent): boolean {
  const sheet = sheetOf(view.state);
  if (!sheet || event.button !== 0) return false;
  event.preventDefault();
  const cell = spareGrid(view)?.at(event.clientX, event.clientY, event.target);
  const next = cell ? gridSelection(view.state.doc, sheet.pos, cell) : null;
  if (!next) return false;
  focusSheet(view);
  if (!next.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(next));
  return true;
}

/* ---------- Scrolling to the selection ---------- */

/** What of the sheet's scroller the fixed parts cover: the strip at the
 *  top and the row numbers at the left, and with them a frozen header row
 *  and a frozen first column. The frame says how much. */
export type Covered = { top: number; left: number };
const covered = new WeakMap<EditorView, () => Covered>();
export const coveredBy = (view: EditorView, measure: () => Covered): void => void covered.set(view, measure);

// The cell the selection ends in, brought clear of the fixed parts. The
// editor's own scrolling takes a position hidden under them for one in
// view.
function scrollToCell(view: EditorView): boolean {
  const state = view.state;
  const sheet = sheetOf(state);
  if (!sheet) return false;
  const selection = state.selection;
  const scroller = paneOf(view.dom);
  if (!scroller) return true;
  // Where the cell is in the window, and in the grid: a spare cell is
  // where the frame draws it.
  let at: { top: number; left: number; bottom: number; right: number } | null = null;
  let where: { top: number; left: number } | null = null;
  if (selection instanceof SpareCell) {
    at = spareGrid(view)?.box(selection) ?? null;
    where = { top: selection.row, left: selection.col };
  } else {
    const $cell = selection instanceof CellSelection ? selection.$headCell : typingCell(selection);
    const cell = $cell ? view.nodeDOM($cell.pos) : null;
    if ($cell && cell instanceof HTMLElement) {
      at = cell.getBoundingClientRect();
      where = TableMap.get($cell.node(-1)).findCell($cell.pos - $cell.start(-1));
    }
  }
  if (!at || !where) return true;
  const port = portOf(scroller);
  const fixed = covered.get(view)?.() ?? { top: 0, left: 0 };
  // A frozen header row and a frozen first column are in view wherever
  // the sheet is: a cell of theirs is scrolled to along the other way only.
  const top = port.top + fixed.top;
  const left = port.left + fixed.left;
  const right = port.left + port.width;
  const bottom = port.top + port.height;
  let dx = 0;
  let dy = 0;
  if (where.top > 0 || !sheet.frozen.header) {
    if (at.top < top) dy = at.top - top;
    else if (at.bottom > bottom) dy = Math.min(at.bottom - bottom, at.top - top);
  }
  if (where.left > 0 || !sheet.frozen.column) {
    if (at.left < left) dx = at.left - left;
    else if (at.right > right) dx = Math.min(at.right - right, at.left - left);
  }
  if (dx || dy) scroller.scrollBy(dx, dy);
  // Rows that wrap are the height they were taken for only once drawn.
  if (dy) holdSelection(view, scroller);
  return true;
}

/** The sheet goes to the cell that holds `pos`: it is the selected one, in
 *  view. How a find shows its match here, since a cell cut to one line may
 *  not show the words found until it is the selected one. False where the
 *  note is what the editor shows. */
export function goToCell(view: EditorView, pos: number): boolean {
  const state = view.state;
  if (!sheetShown(state)) return false;
  const sheet = sheetOf(state);
  const $cell = sheet && pos > sheet.pos && pos < sheet.pos + sheet.table.nodeSize ? cellAround(state.doc.resolve(pos)) : null;
  if ($cell) view.dispatch(state.tr.setSelection(CellSelection.create(state.doc, $cell.pos)).scrollIntoView());
  return true;
}

/* ---------- The plugin ---------- */

/** The host of the editor a state is of; null where the editor was set up
 *  with none. */
export const sheetHost = (state: EditorState): SheetHost | null =>
  (sheetKey.get(state)?.spec as { host?: SheetHost } | undefined)?.host ?? null;

/** The sheet's plugin. It goes in front of the table's others: its press
 *  is the first to hear one. */
const sheetPlugin = (host: SheetHost) => {
  // Whether the last press selected a cell: the click it ends in is then
  // not a link's to follow. A link in a sheet is followed from what shows
  // beside it under the pointer, or with the key that opens it in a tab.
  let selected = false;
  return new Plugin<SheetState>({
    key: sheetKey,
    host,
    state: {
      init: (_config, state) => {
        const asked = host.asked();
        return {
          open: locate(state.doc, asked.open.map((sheet) => ({ ...sheet, pos: -1, left: null }))),
          shown: asked.shown,
          wrap: asked.wrap,
          // A note that opens on one of its sheets comes back to its start.
          note: asked.shown ? state.selection.getBookmark() : null,
          near: null,
          under: 0,
        };
      },
      apply(tr, value, _old, state) {
        const meta = tr.getMeta(sheetKey) as Meta | undefined;
        return meta ? meta.state : followed(value, tr, state.doc);
      },
    },
    props: {
      // A sheet takes the keys also where it cannot be changed (`focusSheet`).
      attributes: (state): Record<string, string> => (sheetShown(state) ? { class: "dk-sheet-on", tabindex: "0" } : {}),
      decorations: looks,
      handleDOMEvents: {
        mousedown: (view, event) => (selected = press(view, event)),
        click: (view, event) => {
          if (!selected || !sheetShown(view.state) || !linkUnder(view, event.target)) return false;
          // Nor is it the web view's to go to.
          event.preventDefault();
          return true;
        },
        // A column's edge is dragged in the strip here, never in a cell:
        // the note's own resizing (tableResize.ts) does not hear the
        // pointer cross one.
        mousemove: (view) => sheetShown(view.state),
      },
      handleScrollToSelection: scrollToCell,
    },
    // The selection stays in the sheet shown, its table and the spare
    // cells around it: what would take it out (a key that leaves a table)
    // leaves it where it was. And only a sheet has spare cells: one that is
    // selected where its table is not the sheet shown (a change undone
    // from the note, which has the selection back that made it) is the
    // cell of the table nearest it.
    appendTransaction(_trs, old, state) {
      const sheet = sheetOf(state);
      const spare = spareOf(state);
      if (spare && (!sheet || spare.table !== sheet.pos)) {
        return state.tr.setSelection(nearestCell(state.doc, spare)).setMeta("addToHistory", false);
      }
      if (!sheet || within(state.selection, sheet.pos, sheet.table)) return null;
      const was = sheetOf(old);
      let back: Selection | null = null;
      if (was && was.id === sheet.id && within(old.selection, was.pos, was.table)) {
        try {
          // The same cells, where they are now.
          const mapped = old.selection.getBookmark().resolve(state.doc);
          if (within(mapped, sheet.pos, sheet.table)) back = asCells(mapped);
        } catch {
          back = null;
        }
      }
      return state.tr.setSelection(back ?? firstCell(state.doc, sheet.pos, sheet.table)).setMeta("addToHistory", false);
    },
    // The host hears what became of its sheets when the note, the selection
    // or the sheets themselves change; scrolling a sheet says nothing new.
    view: (view) => {
      let said = "";
      const say = (state: EditorState) => {
        const report = sheetReport(state);
        const key = JSON.stringify(report);
        if (key === said) return;
        said = key;
        host.report(report);
      };
      say(view.state);
      return {
        update: (now, prev) => {
          const state = now.state;
          const a = sheetKey.getState(prev);
          const b = sheetKey.getState(state);
          if (prev.doc === state.doc && prev.selection.eq(state.selection) && a?.open === b?.open && a?.shown === b?.shown) return;
          say(state);
        },
      };
    },
  });
};

/** .config() entry: the editor keeps sheets for `host`. After the table's
 *  other plugins are in place (tables.ts), so this one is in front. */
export function enableSheets(ctx: Ctx, host: SheetHost) {
  ctx.update(editorStateOptionsCtx, (prev) => (options) => {
    const opts = prev(options);
    return { ...opts, plugins: [sheetPlugin(host), ...(opts.plugins ?? [])] };
  });
}

/* ---------- Opening one, and leaving it ---------- */

/** What opening a table as a sheet is called where an editor is, and where
 *  the sheet will be: whoever offers it says both, in its name and in its
 *  picture, so nothing that opens a tab looks like it will grow in place. */
export function sheetOffer(state: EditorState): { name: string; opens: SheetHost["opens"] } {
  const opens = sheetHost(state)?.opens ?? "here";
  return { name: opens === "tab" ? "Open as a sheet in a new tab" : "Open as a sheet", opens };
}

/** The table the selection is in, asked for as a sheet; from the sheet
 *  shown, back to its table in the note. False outside a table, and where
 *  the view opens no sheets. */
export const toggleSheet: Command = (state, dispatch, view) => {
  const host = sheetHost(state);
  if (!host) return false;
  if (sheetShown(state)) {
    if (dispatch && view) {
      returnToTable(view);
      host.leave();
    }
    return true;
  }
  const open = host.open();
  const asked = tableToOpen(state);
  if (!open || !asked) return false;
  if (dispatch) open(asked.table, asked.heading);
  return true;
};
