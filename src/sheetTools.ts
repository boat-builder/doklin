// A sheet's tools: what the bar over a sheet (SheetBar.tsx, on the Mac and
// in a browser) offers of its table, and comments on a sheet's cells.
//
// The tools. The bar is the app's, outside the editor, so it is told what
// its tools show (`SheetTools`: said by the editor whenever that changes,
// as what became of its sheets is, tableSheet.ts) and asks for one by its
// name (`sheetTool`), the way the iPhone's panel does
// (ios-editor/tableBar.ts). What each shows and does is the menus' own
// list (tableMenus.ts), so a colour picked in the bar is the colour a
// right-click gives. The colours are those of what is selected: of its
// rows where whole rows are, of its columns where whole columns are, else
// of its cells. The stripes and what is frozen are the table's whatever is
// selected, a spare cell too.
//
// Comments. A comment is on words (criticMark.ts), and a sheet cuts a cell
// to one line: the words commented on may not show. So a cell that holds a
// comment says so in its corner (`dk-sheet-commented`, a decoration; the
// mark is styles/sheet.css's), and the cell that shows all it holds (the
// one selected alone, or typed in) shows its comments beside it
// (`commentCell`, `threadsIn`: the editor's host draws the cards). One
// asked for in a sheet goes on the words selected in the cell being typed
// in, else on all the words of the cell the selection started in
// (`commentPlace`). A cell with no words can hold none: a comment's marker
// holds the words it is on.

import { editorStateOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import type { Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, type Command, type EditorState } from "@milkdown/kit/prose/state";
import { CellSelection, cellAround } from "@milkdown/kit/prose/tables";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { collectThreads, wordsIn, type DocThread, type ThreadRange } from "./criticMark";
import type { TableColour } from "./tableColour";
import { typingCell, type Alignment, type ColourOf } from "./tableCommands";
import { alignMenu, colourMenu, tableSwitches } from "./tableMenus";
import { openCell, sheetKey, sheetOf } from "./tableSheet";

/* ---------- What the bar is told ---------- */

/** A colour to give, or none of them (`colour` null), and whether what is
 *  selected says it now. */
export type ToolTint = { name: string; label: string; colour: TableColour | null; chosen: boolean };
/** Something of the table that is on or off. */
export type ToolSwitch = { name: string; label: string; on: boolean };
/** One way to align the columns selected, and whether they are so. */
export type ToolAlign = { name: string; label: string; to: Alignment; chosen: boolean };

/** A sheet's tools, as its bar shows them. Each `name` is what the bar
 *  asks for it by (`sheetTool`). */
export type SheetTools = {
  /** The colours of what is selected, under the heading that says what
   *  that is; null where nothing of the table is selected (a spare cell
   *  is), and then no column is there to align either. */
  colour: { title: string; tints: ToolTint[] } | null;
  stripes: ToolSwitch;
  align: ToolAlign[];
  /** What the sheet keeps in view: the header row, the first column. */
  freeze: ToolSwitch[];
  /** How many comments the table holds, and whether one can be put on
   *  what is selected. */
  comments: { count: number; can: boolean };
};

/** The names of the two tools that are no entry of a menu: a comment on
 *  what is selected, which the editor's host makes (it opens the comment's
 *  card), and the next cell that holds one. */
export const COMMENT_TOOL = "comment";
export const NEXT_COMMENT_TOOL = "next-comment";

const tintName = (name: string) => `tint-${name}`;
const alignName = (to: Alignment) => `align-${to}`;

/** What a colour picked in the bar is given to: the rows selected where
 *  they are whole rows (the whole table too), the columns where they are
 *  whole columns, else the cells. */
function colouredBy(state: EditorState): ColourOf {
  const selection = state.selection;
  if (!(selection instanceof CellSelection)) return "cell";
  if (selection.isRowSelection()) return "row";
  return selection.isColSelection() ? "column" : "cell";
}

/** The tools of the sheet shown; null while the note is. */
export function sheetTools(state: EditorState): SheetTools | null {
  const sheet = sheetOf(state);
  const own = sheet && tableSwitches(state, sheet.pos);
  if (!sheet || !own) return null;
  const colour = colourMenu(state, colouredBy(state));
  const place = commentPlace(state);
  return {
    colour: colour && {
      title: colour.title,
      tints: colour.tints.map(({ name, label, colour: tint, chosen }) => ({ name: tintName(name), label, colour: tint, chosen })),
    },
    stripes: { name: own.stripes.name, label: own.stripes.label, on: own.stripes.on },
    align: alignMenu(state).map(({ to, label, chosen }) => ({ name: alignName(to), label, to, chosen })),
    freeze: own.freeze.map(({ name, label, on }) => ({ name, label, on })),
    comments: { count: commentedCells(state, sheet).threads, can: !!place },
  };
}

/** A tool, by the name the bar knows it by: the menus' own command for it,
 *  on the selection as it is. False for a name that is none, and where the
 *  tool can do nothing. */
export const sheetTool =
  (name: string): Command =>
  (state, dispatch, view) => {
    const sheet = sheetOf(state);
    if (!sheet) return false;
    if (name === NEXT_COMMENT_TOOL) return nextComment(state, dispatch, view);
    const own = tableSwitches(state, sheet.pos);
    const found =
      [own?.stripes, ...(own?.freeze ?? [])].find((it) => it?.name === name)?.command ??
      colourMenu(state, colouredBy(state))?.tints.find((tint) => tintName(tint.name) === name)?.command ??
      alignMenu(state).find((align) => alignName(align.to) === name)?.command;
    return found ? found(state, dispatch, view) : false;
  };

/* ---------- Comments ---------- */

/** What `commentedCells` found, by the document it was found in: the bar
 *  is told its tools with every selection, and finding the comments is a
 *  walk of the whole note. */
const found = new WeakMap<Node, { pos: number; cells: number[]; threads: number }>();

/** The sheet's cells that hold a comment, in the order they stand, and how
 *  many comments that is. */
function commentedCells(state: EditorState, sheet: { pos: number; table: Node }): { cells: number[]; threads: number } {
  const kept = found.get(state.doc);
  if (kept?.pos === sheet.pos) return kept;
  const end = sheet.pos + sheet.table.nodeSize;
  const cells = new Set<number>();
  let threads = 0;
  for (const thread of collectThreads(state.doc)) {
    let counted = false;
    for (const range of thread.ranges) {
      if (range.from <= sheet.pos || range.from >= end) continue;
      const $cell = cellAround(state.doc.resolve(range.from));
      if (!$cell) continue;
      cells.add($cell.pos);
      if (!counted) threads++;
      counted = true;
    }
  }
  const now = { pos: sheet.pos, cells: [...cells].sort((a, b) => a - b), threads };
  found.set(state.doc, now);
  return now;
}

/** The cell whose comments a sheet shows beside it: the one selected
 *  alone, or typed in. As where it starts; -1 for none, and in the note. */
export function commentCell(state: EditorState): number {
  if (!sheetOf(state)) return -1;
  return openCell(state)?.$cell.pos ?? -1;
}

/** The comments on words of the cell that starts at `cell`, in the order
 *  they stand. */
export function threadsIn(doc: Node, cell: number): DocThread[] {
  const node = cell >= 0 ? doc.nodeAt(cell) : null;
  if (!node) return [];
  const end = cell + node.nodeSize;
  return collectThreads(doc).filter((thread) => thread.ranges.some((range) => range.from > cell && range.to < end));
}

/** Where a comment asked for in a sheet goes: the words selected in the
 *  cell being typed in, else all the words of the cell the selection
 *  started in (`cell`: where that cell starts). Null where there is no
 *  such cell (a spare one is selected), or it holds no words. */
export function commentPlace(state: EditorState): (ThreadRange & { cell: number }) | null {
  if (!sheetOf(state)) return null;
  const selection = state.selection;
  const typing = typingCell(selection);
  const $cell = selection instanceof CellSelection ? selection.$anchorCell : typing;
  const cell = $cell?.nodeAfter;
  if (!$cell || !cell) return null;
  const place =
    typing && !selection.empty
      ? { cell: $cell.pos, from: selection.from, to: selection.to }
      : { cell: $cell.pos, from: $cell.pos + 1, to: $cell.pos + cell.nodeSize - 1 };
  return wordsIn(state, place.from, place.to) ? place : null;
}

/** The sheet goes to the next cell that holds a comment after the one the
 *  selection started in, round to the first: how the bar walks a table's
 *  comments. The cell is the selected one, so its comments show. */
const nextComment: Command = (state, dispatch) => {
  const sheet = sheetOf(state);
  if (!sheet) return false;
  const { cells } = commentedCells(state, sheet);
  if (cells.length === 0) return false;
  const selection = state.selection;
  const here = (selection instanceof CellSelection ? selection.$anchorCell : typingCell(selection))?.pos ?? -1;
  const next = cells.find((pos) => pos > here) ?? cells[0];
  dispatch?.(state.tr.setSelection(CellSelection.create(state.doc, next)).scrollIntoView());
  return true;
};

/* ---------- The plugin ---------- */

const toolsKey = new PluginKey<DecorationSet>("doklin-sheet-tools");

/** Each cell of the sheet shown that holds a comment, marked. */
function commented(state: EditorState): DecorationSet {
  const sheet = sheetOf(state);
  if (!sheet) return DecorationSet.empty;
  const marks = commentedCells(state, sheet).cells.flatMap((pos) => {
    const cell = state.doc.nodeAt(pos);
    return cell ? [Decoration.node(pos, pos + cell.nodeSize, { class: "dk-sheet-commented" })] : [];
  });
  return DecorationSet.create(state.doc, marks);
}

/** The plugin of a sheet's tools: the marks of its commented cells, and
 *  what its bar is told (`said`: what the tools show, whenever that
 *  changes; null while the note is shown). */
const sheetToolsPlugin = (said: (tools: SheetTools | null) => void) =>
  new Plugin<DecorationSet>({
    key: toolsKey,
    state: {
      init: (_config, state) => commented(state),
      apply: (tr, value, old, state) =>
        tr.docChanged || sheetKey.getState(old) !== sheetKey.getState(state) ? commented(state) : value,
    },
    props: { decorations: (state) => toolsKey.getState(state) },
    view: (view) => {
      let last = "";
      const say = (state: EditorState) => {
        const tools = sheetTools(state);
        const key = JSON.stringify(tools);
        if (key === last) return;
        last = key;
        said(tools);
      };
      say(view.state);
      return {
        update: (now, prev) => {
          const state = now.state;
          if (prev.doc === state.doc && prev.selection.eq(state.selection) && sheetKey.getState(prev) === sheetKey.getState(state)) return;
          say(state);
        },
      };
    },
  });

/** .config() entry: the editor marks a sheet's commented cells and says
 *  what its bar's tools show. Before `enableSheets` (tableSheet.ts), which
 *  puts the sheet's own plugin in front of this one: that one says first
 *  which sheet a state shows. */
export function enableSheetTools(ctx: Ctx, said: (tools: SheetTools | null) => void) {
  ctx.update(editorStateOptionsCtx, (prev) => (options) => {
    const opts = prev(options);
    return { ...opts, plugins: [sheetToolsPlugin(said), ...(opts.plugins ?? [])] };
  });
}
