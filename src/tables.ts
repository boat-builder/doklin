// A table in an editor: the one place that says what an editor uses for
// one. The Mac's and the browser's editor (Editor.tsx) and the iPhone's
// (ios-editor/main.ts) both set tables up here, so a table is the same
// table in each.
//
// Whose each part is:
//
// - The model (rows, cells, a selection of cells) is prosemirror-tables',
//   which Milkdown's GFM preset wraps, and reads and writes as markdown.
//   What that reading and writing lacks is this app's (tableMarkdown.ts): a
//   line break in a cell, and a table's colours, which the markdown says in
//   comments (tableColour.ts) and the model keeps on the table, its rows
//   and its cells.
// - What a person sees and does is this app's: the frame on the page and
//   typing and selecting in it (tableCells.ts), the clipboard
//   (tableClipboard.ts), what makes and rearranges a table
//   (tableCommands.ts), the grips, bars and menus (tableGrips.ts,
//   TableMenu.tsx), column widths (tableResize.ts, tableWidths.ts), a table
//   shown as a sheet (tableSheet.ts, tableSheetFrame.ts), its colours
//   on the page (tableTints.ts) and the styles (styles/table.css).
// - Nothing is Crepe's. An editor leaves Crepe's Table feature off when it
//   makes its Crepe (`[Crepe.Feature.Table]: false`): that feature is a
//   node view with its handles inside the table, and the Table entry of the
//   slash menu, which Editor.tsx adds as its own.
//
// One piece of the preset is taken out: `keepTableAlignPlugin`. After every
// change to the document it walks every cell of every table to give the
// cell its header's alignment, which in a table of thousands of cells is
// most of what a key costs. Nothing here needs it: what makes or changes a
// cell keeps its column's alignment (tableCommands.ts), and a table pasted
// from another app is put right as it comes in (`pastedTables`).

import type { Editor } from "@milkdown/kit/core";
import { keepTableAlignPlugin } from "@milkdown/kit/preset/gfm";
import { enableTableCells, keepSlashMenuOutOfTables, tableCells, tableView } from "./tableCells";
import { configureTablePaste, pastedTables } from "./tableClipboard";
import { tableGrips, touchTableGrips } from "./tableGrips";
import { configureTableMarkdown, tableMarkdownRemark } from "./tableMarkdown";
import { enableColumnResizing, resizableTableView, type TableWidthStore } from "./tableResize";
import { enableSheetTools } from "./sheetTools";
import { enableSheets, type SheetHost } from "./tableSheet";

export type TableOptions = {
  /** Columns are resized by dragging a border: the widths the note was
   *  saved with, and where they go when they change. */
  widths?: TableWidthStore;
  /** Grips, bars and menus: for a pointer, or for a finger. */
  grips?: "pointer" | "touch";
  /** A table can be shown as a sheet: who keeps the sheets. Wants `grips`,
   *  which draw a sheet's frame. */
  sheets?: SheetHost;
  /** This editor has Crepe's slash menu, which stays shut in a cell. */
  slashMenu?: boolean;
};

/** Everything `editor` uses for tables. Called after the editor's own
 *  clipboard rules are set up (a paste into a table is asked about before
 *  them) and before what must be its last plugin. */
export function setUpTables(editor: Editor, options: TableOptions = {}): void {
  // Before the editor is created, so it is never loaded.
  void editor.remove(keepTableAlignPlugin);
  editor.use(options.widths ? resizableTableView : tableView);
  editor.use([tableMarkdownRemark, ...tableCells, pastedTables].flat());
  if (options.grips) editor.use(options.grips === "touch" ? touchTableGrips : tableGrips);
  editor.config((ctx) => {
    if (options.widths) enableColumnResizing(ctx, options.widths);
    configureTablePaste(ctx);
    configureTableMarkdown(ctx);
    // One plugin of its two goes in front of the resizing one's and the
    // other after every plugin there is, so it is set up after.
    enableTableCells(ctx);
    // In front of those: a press in a sheet is its plugin's first. Right
    // behind it, where the host has a bar for them, a sheet's tools.
    if (options.sheets?.tools) enableSheetTools(ctx, options.sheets.tools);
    if (options.sheets) enableSheets(ctx, options.sheets);
    if (options.slashMenu) keepSlashMenuOutOfTables(ctx);
  });
}
