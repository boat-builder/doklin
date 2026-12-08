// A table's menus: a column's and a row's, from their grips, and a cell's,
// from a right-click. tableGrips.ts asks for one, having left the selection
// on what the menu is about; every entry runs a command of tableCommands.ts
// on that selection, and an entry that can do nothing there is greyed out.
// What a column's and a row's menu hold is tableMenus.ts's, which the
// iPhone's panel draws too.
// The cell's menu also opens the table as a sheet (tableSheet.ts), and in
// a sheet goes back to the table in the note. A sheet's spare cell
// (tableSpare.ts) has a menu too, of one entry: Paste.
// Each of the three has Colour: a panel of the eight tints and None for
// what the menu is about, and the switch for the table's stripes. While it
// is open the wash over the selected cells steps aside (`is-tinting`,
// styles/table.css), so the tints seen are the table's own.

import type { Ctx } from "@milkdown/kit/ctx";
import type { Command } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import ContextMenu, { type ContextMenuItem, type Run } from "./ContextMenu";
import { keys } from "./keys";
import { tableAs } from "./tableClipboard";
import { insertColumn, insertRow, clearCells, deleteColumns, deleteRows, selectedLines } from "./tableCommands";
import type { TableMenuAsk } from "./tableGrips";
import { colourMenu, columnMenu, deleteTableAction, rowMenu, sheetAction, type ColourMenu, type TableAction } from "./tableMenus";

/** The three lines each way of aligning a column is drawn as. */
const ALIGN_LINES = { left: "M2 3.5h10M2 7h6M2 10.5h8", center: "M2 3.5h10M4 7h6M3 10.5h8", right: "M2 3.5h10M6 7h6M4 10.5h8" };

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

/** The class of an editor while a Colour panel is open on it. */
const TINTING = "is-tinting";

/** A menu's Colour panel: the tints to give what the menu is about, the
 *  one it has marked, and the table's stripes. */
function Tints({ menu, pick }: { menu: ColourMenu; pick: (command: Command) => () => void }) {
  return (
    <div className="table-tints">
      <div className="table-tints-title">{menu.title}</div>
      <div className="table-tints-grid" role="group" aria-label={menu.title}>
        {menu.tints.map((tint) => (
          <button
            key={tint.name}
            type="button"
            className="table-tint"
            data-colour={tint.colour ?? undefined}
            aria-label={tint.label}
            aria-pressed={tint.chosen}
            onMouseDown={(event) => event.preventDefault()}
            onClick={pick(tint.command)}
          >
            {tint.colour === null && (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M2 12L12 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            )}
          </button>
        ))}
      </div>
      <div className="sidebar-menu-sep" role="separator" />
      <div className="table-tints-stripes">
        <span>{menu.stripes.label}</span>
        <button
          type="button"
          role="switch"
          className="table-switch"
          aria-checked={menu.stripes.on}
          aria-label={menu.stripes.label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={pick(menu.stripes.command)}
        >
          <span />
        </button>
      </div>
    </div>
  );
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
  // A spare cell of a sheet (tableSpare.ts) holds nothing to take or to
  // change: what is pasted there makes the table reach it.
  if (ask.kind === "spare") {
    const groups = [[{ label: "Paste", keys: keys("⌘V"), onClick: () => void paste(view, ownPaste, onPasteRefused) }]];
    return <ContextMenu x={ask.x} y={ask.y} groups={groups} onClose={onClose} />;
  }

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

  const action = (it: TableAction): ContextMenuItem => entry(it.label, it.command, it.danger);
  const column = ask.kind === "column" ? columnMenu(state) : null;
  const row = ask.kind === "row" ? rowMenu(state) : null;
  const tinting = (open: boolean) => view.dom.closest(".milkdown")?.classList.toggle(TINTING, open);
  const colour = (menu: ColourMenu): ContextMenuItem => ({
    label: "Colour",
    // A note that cannot be changed takes no colour.
    disabled: !view.editable,
    panel: (close: Run) => <Tints menu={menu} pick={(command) => close(run(command))} />,
    onPanel: tinting,
  });

  let groups: ContextMenuItem[][];
  if (column) {
    groups = [
      column.change.map(action),
      column.sort.map(action),
      [
        {
          label: "Align",
          choices: column.align.map(({ to, label, chosen, command }) => ({
            label,
            chosen,
            onClick: run(command),
            icon: (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d={ALIGN_LINES[to]} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            ),
          })),
        },
        action(column.fit),
      ],
      [colour(column.colour)],
      column.remove.map(action),
    ];
  } else if (row) {
    groups = [row.change.map(action), [colour(row.colour)], row.remove.map(action)];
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
    const sheet = sheetAction(state);
    const cells = colourMenu(state, "cell");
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
      cells ? [colour(cells)] : [],
      [
        {
          label: "Copy table as",
          more: [
            { label: "Markdown", onClick: copyAs("markdown") },
            { label: "CSV", onClick: copyAs("csv") },
          ],
        },
        ...(sheet ? [{ label: sheet.label, keys: keys("⌥⌘↩"), disabled: !sheet.command(state), onClick: run(sheet.command) }] : []),
        action(deleteTableAction),
      ],
    ];
  }

  return <ContextMenu x={ask.x} y={ask.y} groups={groups} onClose={onClose} />;
}
