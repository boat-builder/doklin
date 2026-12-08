// A table being edited on the iPhone: what the app's bar over the keyboard
// and its panel in the keyboard's place (ios/Doklin/NoteEditor.swift:
// EditorBar, TablePanel) need of the page.
//
// The bar. While the selection is in a table the app is told so with every
// selection (`tableAt`), and its bar holds a table's keys: the cell before,
// the cell after, a line break, a row under this one, a column right of
// this one, More. Each is a command the keys of a Mac already run
// (tableCells.ts, tableCommands.ts).
//
// The panel. A press of a grip (tableGrips.ts, a finger's manners) asks
// for a column's menu or a row's, and More for the cell's: here all three
// are one panel of four parts (Column, Row, Cell, Table), shown at the
// part asked for, and at the column's for More, which has the most to do
// in it. What the first two hold is the Mac's menus' own list
// (tableMenus.ts); each of the first three has the colours its part can
// take, and the table's part the switches that are the table's own: its
// stripes and, on a device that shows a table as a sheet, what the sheet
// keeps in view (a table's own screen on an iPhone freezes nothing). The
// part shown says what the selection is: its column, its row, its cell (or
// the cells selected, where they are no whole column or row), or as it
// was. So what an entry will change is outlined in the note above the
// panel, and an entry is a command on the selection as everywhere else.
// The cell the panel is about is kept through that (a column selected
// whole no longer says which row it was opened from).
//
// The panel stays while its entries are run, and the app is sent it again
// whenever what it holds changes. It goes when the grips say so (the
// selection left the table, the note took the keys again), when the app
// asks for the keyboard back, or when the app puts it away. Before the
// keyboard comes back, a column or row the panel selected is let go for a
// caret in the cell it was about: Backspace on a column selected whole
// would empty it.

import type { Ctx } from "@milkdown/kit/ctx";
import { TextSelection, type Command, type EditorState } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { cellAfter, cellBefore, lineBreak } from "../tableCells";
import { tableAs } from "../tableClipboard";
import { cellPosition, columnsAt, insertColumn, insertRow, rowsAt, selectedLines, type Lines } from "../tableCommands";
import { TABLE_MENU_EVENT, askCellMenu, tableKeysBack, tableMenuClosed, type TableMenuAsk } from "../tableGrips";
import { colourMenu, columnMenu, deleteTableAction, rowMenu, sheetAction, tableSwitches, type ColourMenu, type TableAction, type TableSwitch } from "../tableMenus";
import { sheetShown } from "../tableSheet";

/** Where in a table the selection is, for the bar: null outside one. */
export type TableAt = { row: number; column: number; rows: number; columns: number };

export function tableAt(state: EditorState): TableAt | null {
  const lines = selectedLines(state);
  return lines && { row: lines.row, column: lines.col, rows: lines.height, columns: lines.width };
}

/** The bar's keys, by the names the app asks for them by (`command`). */
export function tableCommand(ctx: Ctx, view: EditorView, name: string): boolean {
  const run = (command: Command) => command(view.state, view.dispatch, view);
  switch (name) {
    case "tablePrevious":
      return run(cellBefore);
    case "tableNext":
      return run(cellAfter);
    case "tableBreak":
      return run(lineBreak(ctx));
    case "tableAddRow":
      return run(insertRow("below"));
    case "tableAddColumn":
      return run(insertColumn("right"));
    case "tableMore":
      return askCellMenu(view);
    default:
      return false;
  }
}

/* ---------- The panel ---------- */

export type PanelPart = "column" | "row" | "cell" | "table";
/** An entry as the app draws it: `name` is what it asks for it by. */
export type PanelEntry = { name: string; label: string; enabled: boolean; danger: boolean };
export type PanelAlign = { name: string; label: string; chosen: boolean };
/** A colour the part can take: `colour` is its name in the palette
 *  (tableColour.ts), null for none; `chosen`: the part has it now. */
export type PanelTint = { name: string; label: string; colour: string | null; chosen: boolean };
/** Something of the table that is on or off. */
export type PanelSwitch = { name: string; label: string; on: boolean };

/** The panel, as the app is sent it (change both sides: `TablePanel`,
 *  ios/DoklinKit TableEditing.swift): the part shown, what it is about in
 *  words, and what it holds in the groups the app draws, each empty where
 *  the part has none. `change` is what makes, copies and moves its lines;
 *  `copy` answers the table as text. */
export type TablePanel = {
  shown: PanelPart;
  title: string;
  change: PanelEntry[];
  sort: PanelEntry[];
  align: PanelAlign[];
  tints: PanelTint[];
  switches: PanelSwitch[];
  copy: PanelEntry[];
  remove: PanelEntry[];
};

type About = { row: number; col: number };

const COPIES: { name: string; label: string; format: "markdown" | "csv" }[] = [
  { name: "copy-markdown", label: "Copy as Markdown", format: "markdown" },
  { name: "copy-csv", label: "Copy as CSV", format: "csv" },
];


/** The table's own switches, as its part of the panel lists them. What a
 *  sheet keeps in view says in its own words what it is: the Mac's bar has
 *  the two under one heading (SheetBar.tsx). */
function ownSwitches(state: EditorState, lines: Lines): TableSwitch[] {
  const own = tableSwitches(state, lines.start - 1);
  if (!own) return [];
  return [own.stripes, ...(sheetAction(state) ? own.freeze.map((it) => ({ ...it, label: `Freeze ${it.label.toLowerCase()}` })) : [])];
}
const tintName = (name: string) => `tint-${name}`;
const tints = (menu: ColourMenu | null): PanelTint[] =>
  (menu?.tints ?? []).map((it) => ({ name: tintName(it.name), label: it.label, colour: it.colour, chosen: it.chosen }));

/** Whether cells are selected that are no whole column and no whole row. */
const cellsSelected = (state: EditorState): boolean =>
  state.selection instanceof CellSelection && !state.selection.isColSelection() && !state.selection.isRowSelection();

const clamp = (value: number, most: number) => Math.max(0, Math.min(value, most));
const count = (n: number, of: string) => `${n} ${of}${n === 1 ? "" : "s"}`;

/** The words of a cell, on one line. */
const said = (lines: Lines, row: number, col: number): string =>
  lines.table.child(row).child(col).textContent.replace(/\s+/g, " ").trim();

export class TablePanelSession {
  private shown: PanelPart | null = null;
  /** The cell the selection was last in, or the panel is about. */
  private about: About = { row: 0, col: 0 };
  private sent = "";

  constructor(
    private ctx: Ctx,
    private view: EditorView,
    /** The panel as it is now; null when it goes. */
    private post: (panel: TablePanel | null) => void,
  ) {
    view.dom.addEventListener(TABLE_MENU_EVENT, this.asked);
    this.follow();
  }

  destroy() {
    this.view.dom.removeEventListener(TABLE_MENU_EVENT, this.asked);
  }

  private asked = (event: Event) => {
    const ask = (event as CustomEvent<TableMenuAsk | null>).detail;
    if (!ask) {
      if (this.shown) this.gone();
      return;
    }
    this.follow();
    this.show(ask.kind === "row" ? "row" : "column");
  };

  private gone() {
    this.shown = null;
    this.sent = "";
    this.post(null);
  }

  /** The cell the panel is about, from the selection as it is: a caret's
   *  cell; a column selected whole says the column and keeps the row, a
   *  row the other way about. */
  private follow(): Lines | null {
    const state = this.view.state;
    const lines = selectedLines(state);
    if (!lines) return null;
    const selection = state.selection;
    const columns = selection instanceof CellSelection && selection.isColSelection() && !selection.isRowSelection();
    const rows = selection instanceof CellSelection && selection.isRowSelection() && !selection.isColSelection();
    this.about = {
      row: columns ? clamp(this.about.row, lines.height - 1) : rows ? lines.top : lines.row,
      col: rows ? clamp(this.about.col, lines.width - 1) : columns ? lines.left : lines.col,
    };
    return lines;
  }

  /** The editor's state changed: the panel, if it is up, as it is now. */
  update(view: EditorView) {
    this.view = view;
    const lines = this.follow();
    if (this.shown && lines) this.send(lines);
  }

  /** A part of the panel shown (the app's: its picker), and the selection
   *  put on what that part is about. */
  show(part: PanelPart) {
    const lines = this.follow();
    if (!lines) return;
    this.shown = part;
    const { state } = this.view;
    const { row, col } = this.about;
    const want =
      part === "column"
        ? columnsAt(state.doc, lines.start, col, col + 1)
        : part === "row"
          ? rowsAt(state.doc, lines.start, row, row + 1)
          : part === "cell"
            ? CellSelection.create(state.doc, cellPosition(state.doc, lines.start, row, col))
            : null;
    // The selection as it is when it already is that column or that row
    // (a grip's press, more of them selected), or cells: `update` sends
    // the panel after any change.
    const whole =
      part === "column"
        ? lines.left <= col && col < lines.right && lines.top === 0 && lines.bottom === lines.height
        : part === "row"
          ? lines.top <= row && row < lines.bottom && lines.left === 0 && lines.right === lines.width
          : cellsSelected(state);
    if (want && !(state.selection instanceof CellSelection && whole)) this.view.dispatch(state.tr.setSelection(want));
    else this.send(lines);
  }

  private send(lines: Lines) {
    if (!this.shown) return;
    const state = this.view.state;
    const entry = (it: TableAction): PanelEntry => ({ name: it.name, label: it.label, enabled: it.command(state), danger: !!it.danger });
    const column = columnMenu(state);
    const row = rowMenu(state);
    if (!column || !row) return;
    const { row: r, col: c } = this.about;
    const header = said(lines, 0, c);
    const columnTitle = header ? `${header} column` : `Column ${c + 1}`;
    const rowTitle = r === 0 ? "Header row" : `Row ${r}`;
    const selected = (lines.bottom - lines.top) * (lines.right - lines.left);
    // A note that cannot be changed has no colours to choose.
    const editable = this.view.editable;
    const none = { change: [], sort: [], align: [], tints: [], switches: [], copy: [], remove: [] };
    const panel: TablePanel =
      this.shown === "column"
        ? {
            ...none,
            shown: "column",
            title: columnTitle,
            change: [...column.change, column.fit].map(entry),
            sort: column.sort.map(entry),
            align: column.align.map((it) => ({ name: `align-${it.to}`, label: it.label, chosen: it.chosen })),
            tints: editable ? tints(colourMenu(state, "column")) : [],
            remove: column.remove.map(entry),
          }
        : this.shown === "row"
          ? {
              ...none,
              shown: "row",
              title: rowTitle,
              change: row.change.map(entry),
              tints: editable ? tints(colourMenu(state, "row")) : [],
              remove: row.remove.map(entry),
            }
          : this.shown === "cell"
            ? {
                ...none,
                shown: "cell",
                title: cellsSelected(state) && selected > 1 ? count(selected, "cell") : `${columnTitle}, ${rowTitle.toLowerCase()}`,
                tints: editable ? tints(colourMenu(state, "cell")) : [],
              }
            : {
                ...none,
                shown: "table",
                title: `Table of ${count(lines.height - 1, "row")} and ${count(lines.width, "column")}`,
                change: [sheetAction(state)].flatMap((it) => (it ? [entry(it)] : [])),
                switches: editable ? ownSwitches(state, lines).map(({ name, label, on }) => ({ name, label, on })) : [],
                copy: COPIES.map(({ name, label }) => ({ name, label, enabled: true, danger: false })),
                remove: [entry(deleteTableAction)],
              };
    const text = JSON.stringify(panel);
    if (text === this.sent) return;
    this.sent = text;
    this.post(panel);
  }

  /** An entry of a part, run. A copy is not the page's to make (it has
   *  not the person's press to show for it): its text is handed back for
   *  the app to put on the clipboard. */
  run(part: PanelPart, name: string): string | null {
    const state = this.view.state;
    const lines = selectedLines(state);
    if (!lines || !this.shown) return null;
    const copy = part === "table" ? COPIES.find((it) => it.name === name) : undefined;
    if (copy) return tableAs(this.ctx, lines.table, copy.format);
    // A note that cannot be changed can still be looked at as a sheet. The
    // panel goes with the view it was over, and the sheet opens on the
    // cell the panel was about.
    const sheet = part === "table" ? sheetAction(state) : null;
    if (sheet?.name === name) {
      this.toKeys();
      sheet.command(this.view.state, this.view.dispatch, this.view);
      return null;
    }
    if (!this.view.editable) return null;
    const column = part === "column" ? columnMenu(state) : null;
    const row = part === "row" ? rowMenu(state) : null;
    const colour: { name: string; command: Command }[] =
      part === "table"
        ? ownSwitches(state, lines)
        : (colourMenu(state, part)?.tints ?? []).map((it) => ({ name: tintName(it.name), command: it.command }));
    const commands: { name: string; command: Command }[] = column
      ? [...column.change, column.fit, ...column.sort, ...column.remove, ...column.align.map((it) => ({ name: `align-${it.to}`, command: it.command }))]
      : row
        ? [...row.change, ...row.remove]
        : part === "table"
          ? [deleteTableAction]
          : [];
    [...commands, ...colour].find((it) => it.name === name)?.command(state, this.view.dispatch, this.view);
    return null;
  }

  /** The app put the panel away. */
  closed() {
    if (!this.shown) return;
    this.shown = null;
    this.sent = "";
    tableMenuClosed(this.view);
  }

  /** The panel put away by the page itself. */
  private away() {
    tableKeysBack(this.view);
    if (this.shown) this.gone();
  }

  /** Whether the panel is up. */
  get up(): boolean {
    return this.shown !== null;
  }

  /** The keyboard is coming back: the panel goes, and cells selected are
   *  let go for a caret at the end of the cell the panel was about. In a
   *  sheet they stay selected: there the keys are for cells (the arrows
   *  walk them, a letter starts one anew). */
  toKeys() {
    this.away();
    const state = this.view.state;
    const lines = selectedLines(state);
    if (!lines || !(state.selection instanceof CellSelection) || sheetShown(state)) return;
    const at = cellPosition(state.doc, lines.start, clamp(this.about.row, lines.height - 1), clamp(this.about.col, lines.width - 1));
    const cell = state.doc.nodeAt(at);
    if (cell) this.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at + cell.nodeSize - 2)));
  }
}
