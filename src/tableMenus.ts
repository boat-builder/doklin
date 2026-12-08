// What a table's menus hold: a column's, a row's, the colours of either
// and of cells, and what is done to the table whole. One list for every editor. The Mac and a browser draw it as
// menus (TableMenu.tsx) and, over a sheet, as the tools of its bar
// (sheetTools.ts, SheetBar.tsx); the iPhone as a panel in place of its
// keyboard (ios-editor/tableBar.ts, ios/Doklin/TablePanel.swift). Every
// entry is a command of tableCommands.ts on the selection as it is, and one
// that can do nothing there is one its editor greys out. What is the
// table's own whatever is selected (`tableSwitches`) is asked by where the
// table is.

import type { Command, EditorState } from "@milkdown/kit/prose/state";
import { FROZEN, TABLE_COLOURS, type Frozen, type TableColour } from "./tableColour";
import {
  alignColumns,
  alignmentOf,
  clearCells,
  colourOf,
  deleteColumns,
  deleteRows,
  duplicate,
  fitColumns,
  frozenOf,
  insertColumn,
  insertRow,
  isStriped,
  move,
  removeTable,
  selectedLines,
  setColour,
  sortRows,
  toggleFrozenAt,
  toggleStripes,
  toggleStripesAt,
  type Alignment,
  type ColourOf,
} from "./tableCommands";
import { sheetHost, sheetOffer, sheetShown, toggleSheet } from "./tableSheet";

/** Something a menu does. Its name is what a host that is not this page
 *  asks for it by, and never changes with its words. */
export type TableAction = { name: string; label: string; command: Command; danger?: boolean };

/** One way to align a column, and whether the columns selected are so. */
export type TableAlign = { to: Alignment; label: string; chosen: boolean; command: Command };

/** One colour to give, or none of them (`colour` null), and whether what
 *  is selected says it now. Its name is the colour's, and `none`. */
export type TableTint = { name: string; colour: TableColour | null; label: string; chosen: boolean; command: Command };

/** The colours of a column, a row or cells, and the table's stripes, which
 *  are set from wherever its colours are. */
export type ColourMenu = {
  /** What the colours are given to, as the menu's own heading says it. */
  title: string;
  tints: TableTint[];
  stripes: { name: string; label: string; on: boolean; command: Command };
};

export type ColumnMenu = {
  /** Add, copy and move. */
  change: TableAction[];
  sort: TableAction[];
  align: TableAlign[];
  /** As wide as what it holds again. */
  fit: TableAction;
  colour: ColourMenu;
  remove: TableAction[];
};

export type RowMenu = { change: TableAction[]; colour: ColourMenu; remove: TableAction[] };

const ALIGNMENTS: { to: Alignment; label: string }[] = [
  { to: "left", label: "Align left" },
  { to: "center", label: "Align centre" },
  { to: "right", label: "Align right" },
];

const TITLES: Record<ColourOf, string> = { row: "Row colour", column: "Column colour", cell: "Cell colour" };
const named = (colour: TableColour): string => colour[0].toUpperCase() + colour.slice(1);
const STRIPES = { name: "stripes", label: "Striped rows" };
const FREEZE: Record<Frozen, string> = { header: "Header row", column: "First column" };

/** The colours of what is selected, as its rows, its columns or its
 *  cells; null outside a table. */
export function colourMenu(state: EditorState, of: ColourOf): ColourMenu | null {
  if (!selectedLines(state)) return null;
  const now = colourOf(state, of);
  const tint = (colour: TableColour | null): TableTint => ({
    name: colour ?? "none",
    colour,
    label: colour ? named(colour) : "None",
    chosen: now === colour,
    command: setColour(of, colour),
  });
  return {
    title: TITLES[of],
    tints: [tint(null), ...TABLE_COLOURS.map(tint)],
    stripes: { ...STRIPES, on: isStriped(state), command: toggleStripes },
  };
}

/** Something of a table that is on or off. */
export type TableSwitch = { name: string; label: string; on: boolean; command: Command };

/** What is the table's own to switch, whatever of it is selected: its
 *  stripes, and what a sheet of it keeps in view. For the table at `pos`;
 *  null where none is. */
export function tableSwitches(state: EditorState, pos: number): { stripes: TableSwitch; freeze: TableSwitch[] } | null {
  const table = state.doc.nodeAt(pos);
  if (!table || table.type.spec.tableRole !== "table") return null;
  const frozen = frozenOf(table);
  return {
    stripes: { ...STRIPES, on: table.attrs.striped === true, command: toggleStripesAt(pos) },
    freeze: FROZEN.map((of) => ({ name: `freeze-${of}`, label: FREEZE[of], on: frozen[of], command: toggleFrozenAt(pos, of) })),
  };
}

/** The ways to align the columns selected, the one they have marked.
 *  Outside a table none is, and none does anything. */
export function alignMenu(state: EditorState): TableAlign[] {
  const now = alignmentOf(state);
  return ALIGNMENTS.map(({ to, label }) => ({ to, label, chosen: now === to, command: alignColumns(to) }));
}

/** The menu of the columns selected, or of the caret's; null outside a
 *  table. */
export function columnMenu(state: EditorState): ColumnMenu | null {
  const lines = selectedLines(state);
  const colour = colourMenu(state, "column");
  if (!lines || !colour) return null;
  return {
    change: [
      { name: "insert-left", label: "Insert left", command: insertColumn("left") },
      { name: "insert-right", label: "Insert right", command: insertColumn("right") },
      { name: "duplicate", label: "Duplicate", command: duplicate("column") },
      { name: "move-left", label: "Move left", command: move("column", -1) },
      { name: "move-right", label: "Move right", command: move("column", 1) },
    ],
    sort: [
      { name: "sort-up", label: "Sort A to Z", command: sortRows(false) },
      { name: "sort-down", label: "Sort Z to A", command: sortRows(true) },
    ],
    align: alignMenu(state),
    fit: { name: "fit", label: "Fit to content", command: fitColumns },
    colour,
    remove: [
      { name: "clear", label: "Clear contents", command: clearCells },
      { name: "delete", label: lines.right - lines.left > 1 ? "Delete columns" : "Delete column", command: deleteColumns, danger: true },
    ],
  };
}

/** The menu of the rows selected, or of the caret's; null outside a table. */
export function rowMenu(state: EditorState): RowMenu | null {
  const lines = selectedLines(state);
  const colour = colourMenu(state, "row");
  if (!lines || !colour) return null;
  return {
    change: [
      { name: "insert-above", label: "Insert above", command: insertRow("above") },
      { name: "insert-below", label: "Insert below", command: insertRow("below") },
      { name: "duplicate", label: "Duplicate", command: duplicate("row") },
      { name: "move-up", label: "Move up", command: move("row", -1) },
      { name: "move-down", label: "Move down", command: move("row", 1) },
    ],
    colour,
    remove: [
      { name: "clear", label: "Clear contents", command: clearCells },
      { name: "delete", label: lines.bottom - lines.top > 1 ? "Delete rows" : "Delete row", command: deleteRows, danger: true },
    ],
  };
}

/** The table as a sheet, or from its sheet back to the note; null where
 *  the view opens no sheets (tableSheet.ts). */
export function sheetAction(state: EditorState): TableAction | null {
  const shown = sheetShown(state);
  if (!shown && !sheetHost(state)?.open()) return null;
  return { name: "sheet", label: shown ? "Show in the note" : sheetOffer(state).name, command: toggleSheet };
}

/** Taking the whole table out of the note. */
export const deleteTableAction: TableAction = { name: "delete-table", label: "Delete table", command: removeTable, danger: true };
