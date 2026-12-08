// A table of the note open as a sheet (src/tableSheet.ts) in the app's web
// view: on an iPad with a keyboard, which the app says this is or is not.
//
// The Mac keeps sheets as tabs beside their notes (src/sheets.ts). Here
// there is one view and no tabs: the page shows the note, or one of its
// tables as a sheet, and going back to the note lets the sheet go. The app
// draws the sheet's bar (ios/Doklin/SheetBarView.swift) from what this
// sends it, in the words the Mac's bar says (src/sheetWords.ts).
//
// The page itself is the pane (src/panePlace.ts), so it is the page that
// is laid out for a sheet: nothing of it but the editor shows, and it
// scrolls both ways (`is-sheet` on the document, ./editor.css).

import type { EditorView } from "@milkdown/kit/prose/view";
import { paneOf, release } from "../panePlace";
import { revealCell } from "../tableCells";
import { askSheets, focusSheet, returnToTable, type OpenSheet, type SheetHost, type SheetReport, type SheetsAsked } from "../tableSheet";
import { fitSheetColumns } from "../tableSheetFrame";
import { sheetLabel, sheetSize, summaryText } from "../sheetWords";

/** The sheet shown, as the app is sent it (change both sides: `SheetShown`,
 *  ios/DoklinKit TableEditing.swift): what it is called, how big its table
 *  is, and what the selected cells come to, null unless several are. */
export type SheetShown = { label: string; size: string; summary: string | null };

/** What the app says of sheets: whether this device opens them, and
 *  whether a sheet shows all a cell holds, on as many lines as it takes.
 *  The second is one choice for every sheet on the device, the app's to
 *  keep: nothing of the note's. */
export type SheetsSet = { on: boolean; wrap: boolean };

export class SheetSession {
  private set: SheetsSet = { on: false, wrap: false };
  /** The sheet shown; null while the note is. */
  private open: OpenSheet | null = null;
  private made = 0;
  private sent = "null";

  constructor(
    /** The editor there is now. */
    private view: () => EditorView | null,
    /** The sheet shown as it is now; null when the note is shown again. */
    private post: (sheet: SheetShown | null) => void,
  ) {}

  /** The editor's side of this (src/tables.ts, `sheets`). */
  readonly host: SheetHost = {
    asked: () => this.asked(),
    report: (report) => this.heard(report),
    open: () => (this.set.on ? (table) => this.show({ id: `sheet-${++this.made}`, table }) : null),
    opens: "here",
    // Asked for by a key: the note's selection is on the sheet's cells already.
    leave: () => this.show(null),
  };

  private asked(): SheetsAsked {
    return { open: this.open ? [this.open] : [], shown: this.open?.id ?? null, wrap: this.set.wrap };
  }

  /** Whether a sheet is what the page shows. */
  get up(): boolean {
    return this.open !== null;
  }

  /** The app's word on sheets. A device that stops opening them keeps the
   *  one it shows: only the person puts a sheet away. */
  say(set: SheetsSet) {
    const opens = set.on !== this.set.on;
    this.set = set;
    const view = this.view();
    if (!view) return;
    askSheets(view, this.asked());
    // Whether a table opens as a sheet is this host's own word, held by no
    // state of the editor: what offers one (the table's button, its panel)
    // is drawn from the editor's state, so the editor is given it anew.
    if (opens) view.dispatch(view.state.tr);
  }

  /** A new note in the page: nothing of the last one's is shown. */
  reset() {
    this.open = null;
    this.page(false);
    this.tell(null);
  }

  /** The sheet to show, or the note again, at the cell the selection is
   *  on: the one the caret was in, or the one left in the sheet. */
  private show(sheet: OpenSheet | null) {
    const view = this.view();
    if (!view || (!sheet && !this.open)) return;
    this.open = sheet;
    this.page(sheet !== null);
    askSheets(view, this.asked());
    const pane = paneOf(view.dom);
    if (pane) release(pane);
    if (sheet) {
      // A sheet starts at its start, and from there shows the selected cell.
      pane?.scrollTo(0, 0);
      view.dispatch(view.state.tr.scrollIntoView());
    } else if (!revealCell(view)) view.dispatch(view.state.tr.scrollIntoView());
    focusSheet(view);
    if (!sheet) this.tell(null);
  }

  /** The app's bar: back to the note, at the sheet's table. */
  leave() {
    const view = this.view();
    if (!view || !this.open) return;
    returnToTable(view);
    this.show(null);
  }

  /** The app's bar: every column as wide as what it holds. */
  fit() {
    const view = this.view();
    if (!view?.editable || !this.open) return;
    fitSheetColumns(view);
    focusSheet(view);
  }

  private heard(report: SheetReport) {
    const open = this.open;
    const facts = open && report.sheets.find((sheet) => sheet.id === open.id);
    if (!open || !facts) return;
    if (!facts.found) {
      // Its table is no longer in the note (deleted, or its header row
      // changed on another device): the note is what there is to show, and
      // an undo there brings the table back. Not from inside the change
      // that says so.
      queueMicrotask(() => {
        if (this.open?.id === open.id) this.show(null);
      });
      return;
    }
    // A table changed here is still the sheet's: what it is recognised by now.
    this.open = { id: open.id, table: facts.table };
    this.tell({ label: sheetLabel(facts), size: sheetSize(facts), summary: report.summary ? summaryText(report.summary) : null });
  }

  private tell(sheet: SheetShown | null) {
    const text = JSON.stringify(sheet);
    if (text === this.sent) return;
    this.sent = text;
    this.post(sheet);
  }

  /** The page laid out for a sheet, or for the note. */
  private page(sheet: boolean) {
    document.documentElement.classList.toggle("is-sheet", sheet);
  }
}
