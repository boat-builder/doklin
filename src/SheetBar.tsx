// What a pane shows above a table open as a sheet (tableSheet.ts,
// sheets.ts): where the table is, how big it is, what the selected cells
// come to, Wrap and Fit columns. And what it shows in the sheet's place
// when the note no longer holds the table.

import { keys } from "./keys";
import { sheetLabel, sheetSize, summaryText } from "./sheetWords";
import { useSheetSummary, type Sheet } from "./sheets";

type Props = {
  sheet: Sheet;
  /** The editor this bar is over, as its summary is kept (sheets.ts). */
  noteKey: string;
  /** The note's name, which goes back to the table in it. */
  note: string;
  /** The sheet cannot be changed here: the bar says so, and offers nothing
   *  that changes the note. */
  readOnly: boolean;
  wrap: boolean;
  onWrap: () => void;
  onFit: () => void;
  onNote: () => void;
};

export default function SheetBar({ sheet, noteKey, note, readOnly, wrap, onWrap, onFit, onNote }: Props) {
  const summary = useSheetSummary(noteKey);
  return (
    <div className="sheet-bar" data-testid="sheet-bar">
      <button className="sheet-bar-note" onClick={onNote} title={`Show in the note (${keys("⌥⌘↩")})`}>
        <NoteIcon />
        <span className="sheet-bar-name">{note}</span>
      </button>
      <svg className="sheet-bar-chevron" width="8" height="10" viewBox="0 0 8 10" aria-hidden>
        <path d="M2.5 1.5L6 5 2.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="sheet-bar-heading">{sheetLabel(sheet)}</span>
      <span className="sheet-bar-size">{sheetSize(sheet)}</span>
      {readOnly && <span className="sheet-bar-pill">Read-only</span>}
      <span className="sheet-bar-gap" />
      {summary && (
        <span className="sheet-bar-summary" data-testid="sheet-summary">
          {summaryText(summary)}
        </span>
      )}
      <button
        className={`sheet-bar-button ${wrap ? "is-on" : ""}`}
        aria-pressed={wrap}
        onClick={onWrap}
        title={wrap ? "Show one line a cell" : "Show all a cell holds, on as many lines as it takes"}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <path
            d="M2 3.5h10M2 7h8.2a1.9 1.9 0 010 3.8H7.5M2 10.8h2.6M8.9 9.4l-1.5 1.4 1.5 1.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        Wrap
      </button>
      {!readOnly && (
        <button className="sheet-bar-button" onClick={onFit} title="Make every column as wide as what it holds">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            <path
              d="M2 2.5v9M12 2.5v9M4.5 7h5M6 5.2L4.3 7 6 8.8M8 5.2L9.7 7 8 8.8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Fit columns
        </button>
      )}
    </div>
  );
}

/** In a sheet's place, when its table is no longer in the note. The tab
 *  stays: an undo, or the next change from outside, can bring the table
 *  back, and the sheet then shows it again. */
export function SheetGone({ note, onNote }: { note: string; onNote: () => void }) {
  return (
    <div className="sheet-gone" data-testid="sheet-gone">
      <svg width="34" height="34" viewBox="0 0 14 14" aria-hidden>
        <path d="M2.5 2.5h9v9h-9zM2.5 5.6h9M5.6 2.5v9" fill="none" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="sheet-gone-title">This table is no longer in {note}</div>
      <div className="sheet-gone-text">It was deleted, or its header row was changed outside Doklin.</div>
      <button className="sheet-bar-button sheet-gone-button" onClick={onNote}>
        <NoteIcon />
        Open {note}
      </button>
    </div>
  );
}

function NoteIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <path
        d="M3.5 1.5h4.6l2.4 2.4v8.6h-7zM8 1.7v2.4h2.3M5.3 7h3.4M5.3 9.2h3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A sheet's mark in the tab strip: a grid. */
export function SheetIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <path d="M2.5 2.5h9v9h-9zM2.5 5.6h9M5.6 2.5v9" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
