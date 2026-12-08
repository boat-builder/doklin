// What a table's menus hold: a column's, a row's, and what is done to the
// table whole. One list for every editor. The Mac and a browser draw it as
// menus (TableMenu.tsx); the iPhone as a panel in place of its keyboard
// (ios-editor/tableBar.ts, ios/Doklin/TablePanel.swift). Every entry is a
// command of tableCommands.ts on the selection as it is, and one that can
// do nothing there is one its editor greys out.

import type { Command, EditorState } from "@milkdown/kit/prose/state";
import {
  alignColumns,
  alignmentOf,
  clearCells,
  deleteColumns,
  deleteRows,
  duplicate,
  fitColumns,
  insertColumn,
  insertRow,
  move,
  removeTable,
  selectedLines,
  sortRows,
  type Alignment,
} from "./tableCommands";
import { sheetHost, sheetShown, toggleSheet } from "./tableSheet";

/** Something a menu does. Its name is what a host that is not this page
 *  asks for it by, and never changes with its words. */
export type TableAction = { name: string; label: string; command: Command; danger?: boolean };

/** One way to align a column, and whether the columns selected are so. */
export type TableAlign = { to: Alignment; label: string; chosen: boolean; command: Command };

export type ColumnMenu = {
  /** Add, copy and move. */
  change: TableAction[];
  sort: TableAction[];
  align: TableAlign[];
  /** As wide as what it holds again. */
  fit: TableAction;
  remove: TableAction[];
};

export type RowMenu = { change: TableAction[]; remove: TableAction[] };

const ALIGNMENTS: { to: Alignment; label: string }[] = [
  { to: "left", label: "Align left" },
  { to: "center", label: "Align centre" },
  { to: "right", label: "Align right" },
];

/** The menu of the columns selected, or of the caret's; null outside a
 *  table. */
export function columnMenu(state: EditorState): ColumnMenu | null {
  const lines = selectedLines(state);
  if (!lines) return null;
  const now = alignmentOf(state);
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
    align: ALIGNMENTS.map(({ to, label }) => ({ to, label, chosen: now === to, command: alignColumns(to) })),
    fit: { name: "fit", label: "Fit to content", command: fitColumns },
    remove: [
      { name: "clear", label: "Clear contents", command: clearCells },
      { name: "delete", label: lines.right - lines.left > 1 ? "Delete columns" : "Delete column", command: deleteColumns, danger: true },
    ],
  };
}

/** The menu of the rows selected, or of the caret's; null outside a table. */
export function rowMenu(state: EditorState): RowMenu | null {
  const lines = selectedLines(state);
  if (!lines) return null;
  return {
    change: [
      { name: "insert-above", label: "Insert above", command: insertRow("above") },
      { name: "insert-below", label: "Insert below", command: insertRow("below") },
      { name: "duplicate", label: "Duplicate", command: duplicate("row") },
      { name: "move-up", label: "Move up", command: move("row", -1) },
      { name: "move-down", label: "Move down", command: move("row", 1) },
    ],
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
  return { name: "sheet", label: shown ? "Show in the note" : "Open as a sheet", command: toggleSheet };
}

/** Taking the whole table out of the note. */
export const deleteTableAction: TableAction = { name: "delete-table", label: "Delete table", command: removeTable, danger: true };
