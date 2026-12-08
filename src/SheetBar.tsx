// What a pane shows above a table open as a sheet (tableSheet.ts,
// sheets.ts): where the table is, how big it is, its tools, and what the
// selected cells come to. And what it shows in the sheet's place when the
// note no longer holds the table.
//
// The tools are what a right-click offers of the table's look, where
// nobody has to find them: Fill (the colours of what is selected: its
// rows, its columns or its cells, as the list's heading says), the table's
// stripes, the alignment of the selected columns, Freeze (what the sheet
// keeps in view while it is scrolled, the table's own word: tableColour.ts),
// Wrap, Fit columns, and Comment with the table's comments counted. What
// each shows is the editor's to say (`SheetTools`, sheetTools.ts), and the
// bar asks for one by its name. Wrap is this device's and Fit the frame's,
// so each has its own way in.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "./dismiss";
import { keys } from "./keys";
import { COMMENT_TOOL, NEXT_COMMENT_TOOL } from "./sheetTools";
import { sheetLabel, sheetSize, summaryText } from "./sheetWords";
import { useSheetSummary, useSheetTools, type Sheet } from "./sheets";
import TintGrid from "./TintGrid";

type Props = {
  sheet: Sheet;
  /** The editor this bar is over, as its summary and its tools are kept
   *  (sheets.ts). */
  noteKey: string;
  /** The note's name, which goes back to the table in it. */
  note: string;
  /** The sheet cannot be changed here: the bar says so, and offers nothing
   *  that changes the note. */
  readOnly: boolean;
  /** The view has a comment layer: Comment is offered, which a view that
   *  cannot be changed has too. */
  comments: boolean;
  wrap: boolean;
  onWrap: () => void;
  onFit: () => void;
  /** A tool was asked for, by its name (sheetTools.ts). */
  onTool: (name: string) => void;
  onNote: () => void;
};

const icon = (d: string, more?: ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 15 15" aria-hidden>
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
    {more}
  </svg>
);

const ICONS = {
  fill: icon(
    "M6.6 2.2 11.4 7a.9.9 0 0 1 0 1.3l-3.2 3.2a.9.9 0 0 1-1.3 0L3.2 7.8a.9.9 0 0 1 0-1.3L6.6 3.1M5.2 1.6l1.9 1.9M2.9 7.4h8.7",
    <path d="M12.6 9.6c.6.9.9 1.4.9 1.9a.9.9 0 0 1-1.8 0c0-.5.3-1 .9-1.9Z" fill="currentColor" />,
  ),
  stripes: icon("M3.5 2.5h8a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 11V4a1.5 1.5 0 0 1 1.5-1.5Z", <path d="M2.4 5.8h10.2v3.3H2.4z" fill="currentColor" opacity=".38" />),
  left: icon("M2.5 3.5h10M2.5 6.2h6M2.5 8.9h10M2.5 11.6h6"),
  center: icon("M2.5 3.5h10M4.5 6.2h6M2.5 8.9h10M4.5 11.6h6"),
  right: icon("M2.5 3.5h10M6.5 6.2h6M2.5 8.9h10M6.5 11.6h6"),
  freeze: icon(
    "M3.5 2.5h8a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 11V4a1.5 1.5 0 0 1 1.5-1.5Z",
    <path d="M2.4 5.6h10.2M5.6 2.9v9.2" fill="none" stroke="currentColor" strokeWidth="1.6" />,
  ),
  wrap: icon("M2.2 3.8h10.6M2.2 7.5h8.7a2 2 0 0 1 0 4H8M2.2 11.5h2.8M9.5 10 8 11.5 9.5 13"),
  fit: icon("M2.2 2.7v9.6M12.8 2.7v9.6M4.8 7.5h5.4M6.4 5.6 4.6 7.5l1.8 1.9M8.6 5.6l1.8 1.9-1.8 1.9"),
  comment: icon("M3.6 2.6h7.8a1.6 1.6 0 0 1 1.6 1.6v4.6a1.6 1.6 0 0 1-1.6 1.6H7.4l-3 2.4v-2.4h-.8A1.6 1.6 0 0 1 2 8.8V4.2a1.6 1.6 0 0 1 1.6-1.6Z"),
  chevron: (
    <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
      <path d="M1.5 2.8 4 5.3l2.5-2.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  check: (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path d="M2.5 6.4 5 8.8l4.5-5.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
};

// A press on a tool is never the bar's to keep: the sheet's selection, and
// its keys, stay where they are.
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** One of the bar's tools: a picture, named by its title. */
function Tool({
  name,
  title,
  on,
  disabled,
  onClick,
  children,
}: {
  name: string;
  title: string;
  /** For a tool that is on or off: which. */
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`sheet-tool ${on ? "is-on" : ""}`}
      data-tool={name}
      title={title}
      aria-label={title}
      aria-pressed={on}
      disabled={disabled}
      onMouseDown={keepFocus}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

// How near a window's edge a tool's list may come.
const EDGE = 8;

/** A tool that opens a list under itself. The list is drawn over the
 *  window, not in the bar (which is a box of its own to the page, asked
 *  how wide it is). A press anywhere else puts it away, and so does a key,
 *  as with a table's menus (tableGrips.ts): Esc and nothing more, any
 *  other key and then what the key does. The keys are still the sheet's,
 *  which answers Esc before the window hears of it, so the list listens
 *  ahead of it. */
function ListTool({
  name,
  title,
  disabled,
  face,
  children,
}: {
  name: string;
  title: string;
  disabled?: boolean;
  /** The tool's picture. */
  face: ReactNode;
  /** The list, given how to put it away. */
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const tool = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useDismiss(() => setOpen(false), list, open, tool);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (["Shift", "Meta", "Control", "Alt"].includes(event.key)) return;
      setOpen(false);
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  // Under the tool, and on screen where the tool is near the window's edge.
  useLayoutEffect(() => {
    const el = list.current;
    const at = tool.current?.getBoundingClientRect();
    if (!open || !el || !at) return;
    el.style.left = `${Math.max(EDGE, Math.min(at.left, window.innerWidth - el.offsetWidth - EDGE))}px`;
    el.style.top = `${at.bottom + 4}px`;
  }, [open]);
  return (
    <>
      <button
        ref={tool}
        type="button"
        className={`sheet-tool has-list ${open ? "is-open" : ""}`}
        data-tool={name}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => setOpen((was) => !was)}
      >
        {face}
        {ICONS.chevron}
      </button>
      {open &&
        !disabled &&
        createPortal(
          <div ref={list} className="tree-context-menu sheet-tool-list" role="menu" data-tool-list={name} onMouseDown={keepFocus}>
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </>
  );
}

const count = (n: number) => `${n.toLocaleString("en-US")} comment${n === 1 ? "" : "s"}`;

export default function SheetBar({ sheet, noteKey, note, readOnly, comments, wrap, onWrap, onFit, onTool, onNote }: Props) {
  const summary = useSheetSummary(noteKey);
  const tools = useSheetTools(noteKey);
  const tint = tools?.colour?.tints.find((it) => it.chosen)?.colour ?? null;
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
      <div className="sheet-bar-tools" role="toolbar" aria-label="Sheet tools" data-testid="sheet-tools">
        {!readOnly && tools && (
          <>
            <span className="sheet-tool-rule" />
            <ListTool
              name="fill"
              title={tools.colour ? tools.colour.title : "Colour: select a cell of the table first"}
              disabled={!tools.colour}
              face={
                <span className="sheet-tool-fill">
                  {ICONS.fill}
                  <span className="sheet-tool-ink" data-colour={tint ?? undefined} />
                </span>
              }
            >
              {(close) =>
                tools.colour && (
                  <div className="table-tints">
                    <TintGrid
                      title={tools.colour.title}
                      tints={tools.colour.tints}
                      onPick={(name) => {
                        close();
                        onTool(name);
                      }}
                    />
                  </div>
                )
              }
            </ListTool>
            <Tool name={tools.stripes.name} title={tools.stripes.label} on={tools.stripes.on} onClick={() => onTool(tools.stripes.name)}>
              {ICONS.stripes}
            </Tool>
            <span className="sheet-tool-rule sheet-tool-align" />
            {tools.align.map((align) => (
              <span key={align.name} className="sheet-tool-align">
                <Tool name={align.name} title={align.label} on={align.chosen} disabled={!tools.colour} onClick={() => onTool(align.name)}>
                  {ICONS[align.to]}
                </Tool>
              </span>
            ))}
          </>
        )}
        <span className="sheet-tool-rule" />
        {!readOnly && tools && (
          <ListTool name="freeze" title="Freeze: keep in view while scrolling" face={ICONS.freeze}>
            {(close) => (
              <>
                <div className="sheet-tool-list-title">Keep in view while scrolling</div>
                {tools.freeze.map((it) => (
                  <button
                    key={it.name}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={it.on}
                    className="sidebar-menu-item sheet-tool-check"
                    data-tool={it.name}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      close();
                      onTool(it.name);
                    }}
                  >
                    <span className="sheet-tool-tick">{it.on && ICONS.check}</span>
                    {it.label}
                  </button>
                ))}
              </>
            )}
          </ListTool>
        )}
        <Tool
          name="wrap"
          title={wrap ? "Wrap is on: show one line a cell" : "Wrap: show all a cell holds, on as many lines as it takes"}
          on={wrap}
          onClick={onWrap}
        >
          {ICONS.wrap}
        </Tool>
        {!readOnly && (
          <Tool name="fit" title="Fit columns: make every column as wide as what it holds" onClick={onFit}>
            {ICONS.fit}
          </Tool>
        )}
        {comments && tools && (
          <>
            <span className="sheet-tool-rule" />
            <Tool
              name={COMMENT_TOOL}
              title={
                tools.comments.can
                  ? `Comment on this cell (${keys("⌥⌘M")})`
                  : "Comment: select a cell that holds words first"
              }
              disabled={!tools.comments.can}
              onClick={() => onTool(COMMENT_TOOL)}
            >
              {ICONS.comment}
            </Tool>
            {tools.comments.count > 0 && (
              <button
                type="button"
                className="sheet-tool sheet-tool-count"
                data-tool={NEXT_COMMENT_TOOL}
                title={`${count(tools.comments.count)} in this table: go to the next`}
                aria-label={`${count(tools.comments.count)} in this table: go to the next`}
                onMouseDown={keepFocus}
                onClick={() => onTool(NEXT_COMMENT_TOOL)}
              >
                {tools.comments.count.toLocaleString("en-US")}
              </button>
            )}
          </>
        )}
      </div>
      <span className="sheet-bar-gap" />
      {summary && (
        <span className="sheet-bar-summary" data-testid="sheet-summary">
          {summaryText(summary)}
        </span>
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
