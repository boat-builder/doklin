// A table's menus: a column's and a row's, from their grips, and a cell's,
// from a right-click. tableGrips.ts asks for one, having left the selection
// on what the menu is about; every entry runs a command of tableCommands.ts
// on that selection, and an entry that can do nothing there is greyed out.
// The cell's menu also opens the table as a sheet (tableSheet.ts), and in
// a sheet goes back to the table in the note.

import type { Ctx } from "@milkdown/kit/ctx";
import type { Command } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import { keys } from "./keys";
import { tableAs } from "./tableClipboard";
import {
  alignColumns,
  alignmentOf,
  clearCells,
  deleteColumns,
  deleteRows,
  duplicate,
  insertColumn,
  insertRow,
  move,
  removeTable,
  selectedLines,
  sortRows,
  type Alignment,
} from "./tableCommands";
import type { TableMenuAsk } from "./tableGrips";
import { sheetHost, sheetShown, toggleSheet } from "./tableSheet";

const ALIGNMENTS: { to: Alignment; label: string; lines: string }[] = [
  { to: "left", label: "Align left", lines: "M2 3.5h10M2 7h6M2 10.5h8" },
  { to: "center", label: "Align centre", lines: "M2 3.5h10M4 7h6M3 10.5h8" },
  { to: "right", label: "Align right", lines: "M2 3.5h10M6 7h6M4 10.5h8" },
];

/** What is on the clipboard, pasted where the selection is. Where the
 *  platform has a Paste of its own (`Backend.paste`) the menu asks for that:
 *  the paste Cmd+V makes. Elsewhere a menu cannot press Cmd+V: it reads the
 *  clipboard, which the browser may ask the person about or refuse, and
 *  hands the editor a paste of its own. */
async function paste(view: EditorView, own: (() => Promise<void>) | undefined, refused: () => void) {
  if (own) {
    view.focus();
    await own().catch(refused);
    return;
  }
  const data = new DataTransfer();
  try {
    for (const entry of await navigator.clipboard.read()) {
      for (const type of ["text/html", "text/plain"]) {
        if (entry.types.includes(type) && !data.types.includes(type)) data.setData(type, await (await entry.getType(type)).text());
      }
    }
  } catch {
    refused();
    return;
  }
  view.focus();
  view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

export default function TableMenu({
  ask,
  view,
  ctx,
  paste: ownPaste,
  onPasteRefused,
  onClose,
}: {
  ask: TableMenuAsk;
  view: EditorView;
  ctx: Ctx;
  // The platform's own Paste (`Backend.paste`), where it has one.
  paste?: () => Promise<void>;
  // The menu's Paste could not be done.
  onPasteRefused: () => void;
  onClose: () => void;
}) {
  const state = view.state;
  const lines = selectedLines(state);
  if (!lines) return null;

  const run = (command: Command) => () => {
    command(view.state, view.dispatch, view);
    view.focus();
  };
  const entry = (label: string, command: Command, danger = false): ContextMenuItem => ({
    label,
    danger,
    disabled: !command(state),
    onClick: run(command),
  });
  const rows = lines.bottom - lines.top;
  const columns = lines.right - lines.left;

  let groups: ContextMenuItem[][];
  if (ask.kind === "column") {
    const now = alignmentOf(state);
    groups = [
      [
        entry("Insert left", insertColumn("left")),
        entry("Insert right", insertColumn("right")),
        entry("Duplicate", duplicate("column")),
        entry("Move left", move("column", -1)),
        entry("Move right", move("column", 1)),
      ],
      [entry("Sort A to Z", sortRows(false)), entry("Sort Z to A", sortRows(true))],
      [
        {
          label: "Align",
          choices: ALIGNMENTS.map(({ to, label, lines: d }) => ({
            label,
            chosen: now === to,
            onClick: run(alignColumns(to)),
            icon: (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            ),
          })),
        },
      ],
      [entry("Clear contents", clearCells), entry(columns > 1 ? "Delete columns" : "Delete column", deleteColumns, true)],
    ];
  } else if (ask.kind === "row") {
    groups = [
      [
        entry("Insert above", insertRow("above")),
        entry("Insert below", insertRow("below")),
        entry("Duplicate", duplicate("row")),
        entry("Move up", move("row", -1)),
        entry("Move down", move("row", 1)),
      ],
      [entry("Clear contents", clearCells), entry(rows > 1 ? "Delete rows" : "Delete row", deleteRows, true)],
    ];
  } else {
    const clip = (what: "cut" | "copy") => () => {
      view.focus();
      document.execCommand(what);
    };
    const copyAs = (format: "markdown" | "csv") => () =>
      void navigator.clipboard.writeText(tableAs(ctx, lines.table, format)).catch(() => {});
    // A caret alone is nothing to take. The browser's own selection is the
    // one asked: a right-click may have selected the word under it (WebKit
    // does) and the editor reads that a moment after the menu is drawn.
    const nothing = !(state.selection instanceof CellSelection) && (document.getSelection()?.isCollapsed ?? true);
    // Only where this view shows sheets at all.
    const inSheet = sheetShown(state);
    const sheets = inSheet || !!sheetHost(state)?.open();
    groups = [
      [
        { label: "Cut", keys: keys("⌘X"), disabled: nothing, onClick: clip("cut") },
        { label: "Copy", keys: keys("⌘C"), disabled: nothing, onClick: clip("copy") },
        { label: "Paste", keys: keys("⌘V"), onClick: () => void paste(view, ownPaste, onPasteRefused) },
      ],
      [
        entry("Insert row above", insertRow("above")),
        entry("Insert row below", insertRow("below")),
        entry("Insert column left", insertColumn("left")),
        entry("Insert column right", insertColumn("right")),
      ],
      [
        // Several cells selected: emptying them is one of the things to do.
        ...(state.selection instanceof CellSelection && rows * columns > 1 ? [entry("Clear contents", clearCells)] : []),
        entry(rows > 1 ? "Delete rows" : "Delete row", deleteRows),
        entry(columns > 1 ? "Delete columns" : "Delete column", deleteColumns),
      ],
      [
        {
          label: "Copy table as",
          more: [
            { label: "Markdown", onClick: copyAs("markdown") },
            { label: "CSV", onClick: copyAs("csv") },
          ],
        },
        ...(sheets
          ? [{ label: inSheet ? "Show in the note" : "Open as a sheet", keys: keys("⌥⌘↩"), disabled: !toggleSheet(state), onClick: run(toggleSheet) }]
          : []),
        entry("Delete table", removeTable, true),
      ],
    ];
  }

  return <ContextMenu x={ask.x} y={ask.y} groups={groups} onClose={onClose} />;
}
