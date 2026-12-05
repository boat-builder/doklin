// Typing in a table, and selecting its cells: the Mac's editor, the
// browser's and the iPhone's (src/ios-editor/).
//
// One rule holds all of it together: nothing typed, clicked or pasted in a
// cell changes the table's shape or the note around it. Rows and columns
// change through what is meant to change them: a handle, Tab or Return at
// the table's end, a paste of more cells than there are.
//
// A table is in one of two states. A caret or a text selection inside ONE
// cell is typing; a CellSelection is cells selected. A selection that would
// be neither (text running from one cell into another, or from the note
// into part of a table) is made one of them as soon as it appears, so what
// a key then does is never left to how ProseMirror fits a replace across
// cell borders, which is to merge and drop rows.
//
// Where each piece sits, and why there:
//
// - The table's node view (TableNodeView) holds the table and nothing
//   else, so a press in a cell is ProseMirror's: one click is a caret, and
//   prosemirror-tables' own handler does drag and Shift+click. The grips,
//   the bars and the menus lie over the editor: tableGrips.ts.
// - Keys while typing (Return, Tab, Cmd+A, Shift+Return, Esc) and the keys
//   for rows (insert, move, delete: tableCommands.ts does the work) are
//   entries in Milkdown's keymap, the LAST plugin, so the `@` list and the
//   slash menu have the keys first when they are open.
// - Keys while cells are selected, and the selections that are put right,
//   are a plugin put FIRST (as tableResize.ts does): ahead of
//   prosemirror-tables, whose arrow keys would otherwise drop the selection
//   to a caret.

import type { Ctx } from "@milkdown/kit/ctx";
import { editorStateOptionsCtx } from "@milkdown/kit/core";
import { hardbreakSchema } from "@milkdown/kit/preset/commonmark";
import { addRowWithAlignment, tableKeymap, tableSchema } from "@milkdown/kit/preset/gfm";
import { closeHistory } from "@milkdown/kit/prose/history";
import type { Node, ResolvedPos } from "@milkdown/kit/prose/model";
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type PluginSpec,
  type PluginView,
  type Transaction,
} from "@milkdown/kit/prose/state";
import {
  CellSelection,
  TableMap,
  addColumn,
  cellAround,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  nextCell,
  selectedRect,
  selectionCell,
} from "@milkdown/kit/prose/tables";
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type ViewMutationRecord,
} from "@milkdown/kit/prose/view";
import { $shortcut, $view } from "@milkdown/kit/utils";
import { cellBreaksRemark, configureCellBreaks } from "./tableCellBreaks";
import {
  cellPosition,
  deleteRows,
  insertRow,
  isTableCommand,
  move,
  selectedLines,
  typingCell,
} from "./tableCommands";

/* ---------- The node view ---------- */

/** What the frame is called on the page (styles/table.css): the block a
 *  table is, and the part of it that scrolls sideways. The table is the one
 *  `table` in it, since a cell holds no table. */
export const TABLE_BLOCK = "dk-table";
export const TABLE_SCROLLER = "dk-table-scroller";

export class TableNodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  /** The table itself: `dom` is the block around its scroller. */
  table: HTMLTableElement;

  constructor(public node: Node) {
    this.dom = document.createElement("div");
    this.dom.className = TABLE_BLOCK;
    const scroller = this.dom.appendChild(document.createElement("div"));
    scroller.className = TABLE_SCROLLER;
    this.table = scroller.appendChild(document.createElement("table"));
    this.contentDOM = this.table.appendChild(document.createElement("tbody"));
  }

  update(node: Node): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    return true;
  }

  // What is not the rows is the view's own (the widths tableResize.ts sets
  // on the table and its columns): ProseMirror has nothing to read there.
  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return mutation.type !== "selection" && !this.contentDOM.contains(mutation.target);
  }
}

/** The table's node view where columns are not resized (the iPhone). */
export const tableView = $view(tableSchema.node, () => (node: Node) => new TableNodeView(node));

/* ---------- Where a selection is ---------- */

type Around = { pos: number; node: Node };

function tableAround($pos: ResolvedPos): Around | null {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.spec.tableRole === "table") return { pos: $pos.before(d), node: $pos.node(d) };
  }
  return null;
}

/** A table at a position inside it: its map, and where its cells are. */
function tableAt(doc: Node, start: number) {
  const table = doc.nodeAt(start - 1);
  if (!table) throw new RangeError("no table at this position");
  const map = TableMap.get(table);
  return { table, map, tableStart: start, left: 0, top: 0, right: map.width, bottom: map.height };
}

/** The text of the cell at `pos`, selected. */
const textOf = (doc: Node, pos: number): TextSelection => {
  const cell = doc.nodeAt(pos);
  if (!cell) throw new RangeError("no cell at this position");
  return TextSelection.create(doc, pos + 2, pos + cell.nodeSize - 2);
};

/** Rows and columns added at a table's end until it has this many. */
export function growTable(ctx: Ctx, tr: Transaction, start: number, rows: number, cols: number): void {
  for (let t = tableAt(tr.doc, start); t.map.width < cols; t = tableAt(tr.doc, start)) addColumn(tr, t, t.map.width);
  for (let t = tableAt(tr.doc, start); t.map.height < rows; t = tableAt(tr.doc, start)) {
    addRowWithAlignment(ctx, tr, t, t.map.height);
  }
}

/* ---------- Keys while typing in a cell ---------- */

// Return: the cell below, its text selected so typing replaces it; from the
// last row, a new row.
const cellBelow =
  (ctx: Ctx): Command =>
  (state, dispatch) => {
    const $cell = typingCell(state.selection);
    if (!$cell) return false;
    if (dispatch) {
      const start = $cell.start(-1);
      const { top, left } = TableMap.get($cell.node(-1)).findCell($cell.pos - start);
      const tr = state.tr;
      growTable(ctx, tr, start, top + 2, 0);
      tr.setSelection(textOf(tr.doc, cellPosition(tr.doc, start, top + 1, left)));
      dispatch(closeHistory(tr).scrollIntoView());
    }
    return true;
  };

// Tab: the next cell; from the last one, a new row and its first cell (the
// stock answer there is the indent plugin's four spaces).
const cellAfter =
  (ctx: Ctx): Command =>
  (state, dispatch) => {
    if (!isInTable(state)) return false;
    if (goToNextCell(1)(state, dispatch)) return true;
    if (dispatch) {
      const start = selectionCell(state).start(-1);
      const rows = tableAt(state.doc, start).map.height;
      const tr = state.tr;
      growTable(ctx, tr, start, rows + 1, 0);
      tr.setSelection(textOf(tr.doc, cellPosition(tr.doc, start, rows, 0)));
      dispatch(closeHistory(tr).scrollIntoView());
    }
    return true;
  };

// Shift+Tab: the cell before; in the first one it stays (the stock answer
// there is none, and the browser's is to leave the editor).
const cellBefore: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  goToNextCell(-1)(state, dispatch);
  return true;
};

// Shift+Return, Option+Return: a line break in the cell. Milkdown's own
// command is kept out of tables, and turns a second break into a new
// paragraph, which a cell cannot hold.
const lineBreak =
  (ctx: Ctx): Command =>
  (state, dispatch) => {
    if (!typingCell(state.selection)) return false;
    dispatch?.(state.tr.replaceSelectionWith(hardbreakSchema.type(ctx).create(), false).scrollIntoView());
    return true;
  };

// Cmd+A: this cell's text; again, every cell of the table; again, the note
// (the base keymap's, by answering false).
const selectWider: Command = (state, dispatch) => {
  const selection = state.selection;
  const $cell = selection instanceof CellSelection ? selection.$anchorCell : typingCell(selection);
  if (!$cell) return false;
  let wider: Selection | null = null;
  if (selection instanceof CellSelection) {
    if (selection.isRowSelection() && selection.isColSelection()) return false;
  } else {
    const text = textOf(state.doc, $cell.pos);
    if (!text.empty && !(text.from === selection.from && text.to === selection.to)) wider = text;
  }
  if (!wider) {
    const start = $cell.start(-1);
    const { map } = tableAt(state.doc, start);
    wider = CellSelection.create(state.doc, start + map.map[0], start + map.map[map.map.length - 1]);
  }
  dispatch?.(state.tr.setSelection(wider));
  return true;
};

// Esc: the cell the caret is in, selected, as a spreadsheet leaves a cell
// it was typing in. Arrows then go from cell to cell.
const selectCell: Command = (state, dispatch) => {
  const $cell = typingCell(state.selection);
  if (!$cell) return false;
  dispatch?.(state.tr.setSelection(new CellSelection($cell)));
  return true;
};

// A key that rearranges rows is the table's whenever the selection is in
// one, also where it can do nothing (the header row does not move): left to
// the browser, Cmd+Shift+Backspace would delete the cell's text.
const inTable =
  (command: Command): Command =>
  (state, dispatch) => {
    if (!selectedLines(state)) return false;
    command(state, dispatch);
    return true;
  };

// Above Milkdown's own entries for the same keys (its table keymap is 100).
const FIRST = 200;

const typingKeys = $shortcut((ctx) => ({
  Enter: { key: "Enter", onRun: () => cellBelow(ctx), priority: FIRST },
  "Shift-Enter": { key: "Shift-Enter", onRun: () => lineBreak(ctx), priority: FIRST },
  "Alt-Enter": { key: "Alt-Enter", onRun: () => lineBreak(ctx), priority: FIRST },
  Tab: { key: "Tab", onRun: () => cellAfter(ctx), priority: FIRST },
  "Shift-Tab": { key: "Shift-Tab", onRun: () => cellBefore, priority: FIRST },
  "Mod-a": { key: "Mod-a", onRun: () => selectWider, priority: FIRST },
  Escape: { key: "Escape", onRun: () => selectCell, priority: FIRST },
}));

// Rows from the keyboard, while typing and while cells are selected: a row
// above or below (Cmd+Option+arrow), the rows moved (Option+Shift+arrow),
// the rows removed (Cmd+Shift+Backspace).
const rowKeys = $shortcut(() => ({
  "Mod-Alt-ArrowUp": { key: "Mod-Alt-ArrowUp", onRun: () => inTable(insertRow("above")), priority: FIRST },
  "Mod-Alt-ArrowDown": { key: "Mod-Alt-ArrowDown", onRun: () => inTable(insertRow("below")), priority: FIRST },
  "Alt-Shift-ArrowUp": { key: "Alt-Shift-ArrowUp", onRun: () => inTable(move("row", -1)), priority: FIRST },
  "Alt-Shift-ArrowDown": { key: "Alt-Shift-ArrowDown", onRun: () => inTable(move("row", 1)), priority: FIRST },
  "Mod-Shift-Backspace": { key: "Mod-Shift-Backspace", onRun: () => inTable(deleteRows), priority: FIRST },
}));

/* ---------- Keys while cells are selected ---------- */

const ARROWS: Record<string, ["horiz" | "vert", 1 | -1]> = {
  ArrowLeft: ["horiz", -1],
  ArrowRight: ["horiz", 1],
  ArrowUp: ["vert", -1],
  ArrowDown: ["vert", 1],
};

// A key that types something: the selection gives way to the text of the
// cell it started in, and the key then replaces that as any typing would.
// (Left alone, the key press replaces the cell the selection ENDED in and
// empties the others.)
const types = (event: KeyboardEvent) =>
  !event.metaKey &&
  !event.ctrlKey &&
  (event.key.length === 1 || event.key === "Dead" || event.key === "Process" || event.keyCode === 229);

// Delete on whole rows or whole columns that hold nothing takes them away
// (on cells that hold something, prosemirror-tables empties them first). The
// header row stays, and so does the last row under it: a table is both.
function removeEmptyLines(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const selection = state.selection as CellSelection;
  const rows = selection.isRowSelection();
  const cols = selection.isColSelection();
  if (!rows && !cols) return false;
  let empty = true;
  selection.forEachCell((cell) => {
    if (cell.firstChild && cell.firstChild.content.size > 0) empty = false;
  });
  if (!empty) return false;
  if (rows && cols) return deleteTable(state, dispatch);
  if (cols) return deleteColumn(state, dispatch);
  const rect = selectedRect(state);
  const left = rect.map.height - 1 - (rect.bottom - rect.top);
  if (rect.top > 0 && left > 0) deleteRow(state, dispatch);
  return true;
}

function cellKeys(view: EditorView, event: KeyboardEvent): boolean {
  const { state } = view;
  const selection = state.selection;
  const arrow = ARROWS[event.key];

  if (selection instanceof CellSelection) {
    if (event.metaKey || event.ctrlKey) return false;
    if (arrow) {
      // With Option it is a key of the keymap's (the rows moved).
      if (event.altKey) return false;
      const [axis, dir] = arrow;
      // Shift: one cell further, and nothing at the table's edge.
      if (event.shiftKey) {
        const $head = nextCell(selection.$headCell, axis, dir);
        if ($head) view.dispatch(state.tr.setSelection(new CellSelection(selection.$anchorCell, $head)).scrollIntoView());
        return true;
      }
      // Alone: the one cell next to where the selection started. Past the
      // top or the bottom is out of the table, as it is while typing.
      const $cell = selection.$anchorCell;
      const $next = nextCell($cell, axis, dir);
      const next = $next
        ? new CellSelection($next)
        : axis === "horiz"
          ? new CellSelection($cell)
          : Selection.near(state.doc.resolve(dir < 0 ? $cell.before(-1) : $cell.after(-1)), dir);
      if (!next.eq(selection)) view.dispatch(state.tr.setSelection(next).scrollIntoView());
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      const text = textOf(state.doc, selection.$anchorCell.pos);
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, text.to)).scrollIntoView());
      return true;
    }
    if (event.key === "Backspace" || event.key === "Delete") return removeEmptyLines(state, view.dispatch);
    if (types(event)) view.dispatch(state.tr.setSelection(textOf(state.doc, selection.$anchorCell.pos)));
    return false;
  }

  // A selection from the note that took a table in (`contained` below) has
  // its head at the table's far end. Shift+arrow back toward where it
  // started lets go of the table whole; left to themselves the browser
  // would move into the table and prosemirror-tables would start selecting
  // cells from there.
  if (arrow && event.shiftKey && !event.metaKey && !event.ctrlKey && selection instanceof TextSelection) {
    const table = tableAround(selection.$head);
    if (!table || tableAround(selection.$anchor)?.pos === table.pos) return false;
    const before = selection.anchor < table.pos;
    if (arrow[1] < 0 !== before) return false;
    const outside = Selection.findFrom(
      state.doc.resolve(before ? table.pos : table.pos + table.node.nodeSize),
      before ? -1 : 1,
      true,
    );
    if (outside) {
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, selection.anchor, outside.head)).scrollIntoView());
    }
    return true;
  }
  return false;
}

/* ---------- Selections put right ---------- */

/** What a text selection that is neither state becomes; null when it is
 *  already one of them. */
function contained(state: EditorState): Selection | null {
  const selection = state.selection;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { $anchor, $head } = selection;
  const doc = state.doc;
  const from = tableAround($anchor);
  const to = tableAround($head);
  if (!from && !to) return null;
  if (from && to && from.pos === to.pos) {
    // Two cells of one table: those cells, and the ones between. A selection
    // that ends at the very start of the next cell took nothing from it:
    // prosemirror-tables makes that one the first cell's text.
    const $a = cellAround($anchor);
    const $h = cellAround($head);
    if (!$a || !$h || $a.pos === $h.pos || selection.$to.parentOffset === 0) return null;
    return new CellSelection($a, $h);
  }
  // A table one end is in and the other is not: all of it, so that typing
  // over the selection or deleting it takes the table whole, never some of
  // its rows.
  const forward = selection.anchor < selection.head;
  const edge = (table: Around, end: boolean): number => {
    const found = Selection.findFrom(doc.resolve(end ? table.pos + table.node.nodeSize : table.pos), end ? -1 : 1, true);
    return found ? found.head : end ? table.pos + table.node.nodeSize : table.pos;
  };
  const anchor = from ? edge(from, !forward) : selection.anchor;
  const head = to ? edge(to, forward) : selection.head;
  if (anchor === selection.anchor && head === selection.head) return null;
  return TextSelection.create(doc, anchor, head);
}

/** The cell the selection started in, as its position; -1 outside a table. */
const anchorCell = (selection: Selection): number =>
  selection instanceof CellSelection ? selection.$anchorCell.pos : (cellAround(selection.$anchor)?.pos ?? -1);

/* ---------- How selected cells look ---------- */

// prosemirror-tables marks each selected cell; these say which of them are
// on the selection's edge, so App.css can draw ONE outline around all of
// them, and which one it started in, which stays clear (the cell typing
// goes to).
function outline(state: EditorState): DecorationSet | null {
  const selection = state.selection;
  if (!(selection instanceof CellSelection)) return null;
  const $anchor = selection.$anchorCell;
  const start = $anchor.start(-1);
  const { table, map } = tableAt(state.doc, start);
  const rect = map.rectBetween($anchor.pos - start, selection.$headCell.pos - start);
  const decorations: Decoration[] = [];
  for (let row = rect.top; row < rect.bottom; row++) {
    for (let col = rect.left; col < rect.right; col++) {
      const at = map.map[row * map.width + col];
      const cell = table.nodeAt(at);
      if (!cell) continue;
      const pos = start + at;
      const names = [
        row === rect.top && "selected-top",
        row === rect.bottom - 1 && "selected-bottom",
        col === rect.left && "selected-left",
        col === rect.right - 1 && "selected-right",
        pos === $anchor.pos && "selected-first",
      ].filter(Boolean);
      if (names.length > 0) decorations.push(Decoration.node(pos, pos + cell.nodeSize, { class: names.join(" ") }));
    }
  }
  return DecorationSet.create(state.doc, decorations);
}

/* ---------- The plugin ---------- */

const cellsPlugin = () =>
  new Plugin({
    key: new PluginKey("doklin-table-cells"),
    props: { handleKeyDown: cellKeys, decorations: outline },
    appendTransaction(_trs, _oldState, state) {
      const fixed = contained(state);
      return fixed ? state.tr.setSelection(fixed) : null;
    },
  });

// One undo step for each cell's edits, and one for each command
// (tableCommands.ts): the history's group ends when the caret is in another
// cell, whatever took it there, and after a command. It ends after what the
// other plugins add to that change (the paragraph a table made at the note's
// end gets under it), which is why this plugin is the last of them all:
// anything added after the end is a step of its own to undo.
const stepsPlugin = () =>
  new Plugin({
    key: new PluginKey("doklin-table-steps"),
    appendTransaction(trs, oldState, state) {
      const was = trs.reduce((pos, t) => (pos < 0 ? pos : t.mapping.map(pos)), anchorCell(oldState.selection));
      return anchorCell(state.selection) === was && !trs.some(isTableCommand) ? null : closeHistory(state.tr);
    },
  });

/* ---------- The slash menu ---------- */

// Every entry of Crepe's slash menu is a block (a heading, a list, a table,
// a picture), and a cell holds none of them: "/table" in a cell cut the
// table in three. So the menu stays shut in a table, and a slash typed
// there is a slash. Crepe has no say in when its menu shows; this wraps the
// plugin spec it registers, found by the name its slash factory gives it.
const SLASH_MENU = "CREPE_MENU_SLASH_SPEC";

export function keepSlashMenuOutOfTables(ctx: Ctx) {
  ctx.update<PluginSpec<unknown>, string>(SLASH_MENU, (spec) => ({
    ...spec,
    view: (editorView) => {
      const menu = spec.view?.(editorView) as (PluginView & { hide?: () => void }) | undefined;
      return {
        update: (view, prev) => {
          if (tableAround(view.state.selection.$head)) menu?.hide?.();
          else menu?.update?.(view, prev);
        },
        destroy: () => menu?.destroy?.(),
      };
    },
  }));
}

/* ---------- Set-up ---------- */

// tables.ts puts these in an editor, beside the rest of what a table is.

/** The plugins of all of the above, beside the node view (`tableView`, or
 *  tableResize.ts's where columns are resized). */
export const tableCells = [cellBreaksRemark, typingKeys, rowKeys].flat();

/** .config() entry. */
export function enableTableCells(ctx: Ctx) {
  configureCellBreaks(ctx);
  // Return moves down a table (above); Cmd+Return is what leaves it.
  ctx.update(tableKeymap.key, (prev) => ({ ...prev, ExitTable: { ...prev.ExitTable, shortcuts: "Mod-Enter" } }));
  ctx.update(editorStateOptionsCtx, (prev) => (options) => {
    const opts = prev(options);
    return { ...opts, plugins: [cellsPlugin(), ...(opts.plugins ?? []), stepsPlugin()] };
  });
}
