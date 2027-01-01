import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CrepeFeature, makeCrepe, type Crepe } from "./crepeParts";
import { Milkdown, MilkdownProvider, useEditor } from "@milkdown/react";
import { commandsCtx, editorViewCtx, EditorStatus } from "@milkdown/kit/core";
import {
  addBlockTypeCommand,
  clearTextInCurrentBlockCommand,
  codeBlockSchema,
} from "@milkdown/kit/preset/commonmark";
import { codeBlockConfig, CodeMirrorBlock } from "@milkdown/kit/component/code-block";
import { blockConfig } from "@milkdown/kit/plugin/block";
import { Selection, TextSelection, type PluginSpec } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import { FLOWCHART_PREVIEW_WAITING, flowchartPreview, mermaidLanguage } from "./flowchartBlock";
import { isMermaidLanguage } from "./flowchart/kind";
import { FRAME } from "./flowchart/index";
import { drawingLanguage, drawingPreview, isDrawingLanguage } from "./drawing";
import {
  searchKey,
  searchPlugin,
  getSearchState,
  type SearchInfo,
  type SearchMeta,
} from "./searchPlugin";
import { criticActivePlugin, criticActiveKey, criticEscapePlugin, setActiveThread } from "./criticPlugin";
import { watchCardsRoom } from "./commentsRoom";
import { configureClipboard, copyAsMarkdown, copyAsMarkdownNotice, copyPlugin } from "./clipboard";
import { glideTo } from "./panePlace";
import { besideBlock, besideGap } from "./blockHandle";
import { revealCell } from "./tableCells";
import { setUpTables } from "./tables";
import {
  askSheets,
  focusSheet,
  goToCell,
  returnToTable,
  sheetShown as showsSheet,
  type SheetReport,
  type SheetTable,
  type SheetsAsked,
} from "./tableSheet";
import { fitSheetColumns } from "./tableSheetFrame";
import { COMMENT_TOOL, NEXT_COMMENT_TOOL, commentCell, commentPlace, sheetTool, threadsIn, type SheetTools } from "./sheetTools";
import { insertTable } from "./tableCommands";
import { TABLE_MENU_EVENT, tableMenuClosed, type TableMenuAsk } from "./tableGrips";
import TableMenu from "./TableMenu";
import { keys } from "./keys";
import { linkToFollow } from "./commentWords";
import { linkOpenPlugin, openInBrowserTab, type LinkOpener } from "./linkOpen";
import {
  configureLinkMark,
  configureNotePaste,
  linkContextCtx,
  linkPlugins,
  NO_LINKS,
  readsAs,
  relinkDocument,
  setNoteRecords,
  type LinkContext,
} from "./linkMark";
import { mentionPlugin } from "./mentionMenu";
import { firstBlockPlugin, markHeadings } from "./blockClasses";
import { configureSections, viewSections } from "./viewSections";
import { readView, type View } from "./viewFile";
import { fieldAt, fieldHit } from "./viewFields";
import { showView, viewDrawPlugin, viewValuesPlugin } from "./viewDraw";
import { noteHeadPlugin, showHead, type NoteHead } from "./noteHead";
import { showChanges, versionChangesPlugin, type Changes } from "./versionChanges";
import "./styles/views.css";
import { asWritten, configureAsWritten } from "./asWritten";
import { leaveTopPlugin } from "./leaveTop";
import type { LinkRecord, PersonRecord } from "./metaFile";
import type { TableCols } from "./tableWidths";
import { inlineCodeNewlines } from "./inlineCodeNewlines";
import { codeTheme } from "./codeTheme";
import { codeScroll } from "./codeScroll";
import {
  criticCommentSchema,
  criticRemark,
  collectThreads,
  getThread,
  createThread,
  updateCommentBody,
  addReply,
  deleteReply,
  deleteThread,
  refreshThreadBodies,
  type CommentEntry,
} from "./criticMark";
import CommentsRail, { type RailThread, type EditTarget, type RailAgents, type RailLinks, type RailPeople } from "./CommentsRail";
import DocOutline from "./DocOutline";
import CalloutPicker from "./CalloutPicker";
import DriveEmbedPicker from "./DriveEmbedPicker";
import { configureEmbedPaste, driveEmbedPlugins } from "./driveEmbedView";
import { driveLinks } from "./driveLinks";
import { PICKER_ALSO, PICKER_TITLE } from "./driveWords";
import {
  CALLOUT_NODE,
  CALLOUT_PICK_EVENT,
  calloutMenuIcon,
  calloutPlugins,
  removeCallout,
  runInsertCallout,
  setCalloutKind,
  type CalloutPickDetail,
} from "./callout";

// Crepe's common stylesheet, as scripts/editor-styles.mjs takes it.
import "./styles/crepe.css";
import "@milkdown/crepe/theme/frame.css";
import "./styles/docLinks.css";
import "./styles/driveEmbed.css";
import "./styles/table.css";
import "./styles/sheet.css";

/* ---------- Code block lifetime ----------
   Crepe's code-block node view lazy-mounts CodeMirror when a block comes
   within 200px of the viewport and tears it back down 5s after it leaves,
   swapping a static <pre> placeholder back in. App.css gives that placeholder
   the mounted editor's exact metrics so the swap costs no height — but a
   DIAGRAM block can't be matched that way: mounted it shows the picture,
   torn down it shows the source text, and the two differ by hundreds of
   pixels.

   That mismatch is enough to make the swap self-sustaining. With the block
   just off-screen, a teardown that grows it (source taller than diagram)
   pushes it back inside the observer's 200px margin, which remounts it,
   which shrinks it out of the margin again — so 5s later it tears down once
   more. The reader sees the document jump, forever, on a page nobody is
   touching (verify-harness/blink-idle.*: a 5.03s beat, ~±500px of scroll).

   So once a block is mounted, it stays mounted. What that gives up is a
   memory optimization — one CodeMirror per code block the reader actually
   scrolled past, a handful in a document-sized editor — and what it buys
   back, besides the oscillation, is the jump when scrolling up past a
   diagram. The value must stay a legal setTimeout delay: past 2^31-1 ms
   timers fire immediately, which would bring the teardown back with worse
   timing than it has now. */
CodeMirrorBlock.TEARDOWN_DELAY = 2 ** 31 - 1;

// Imperative handle the host (App) uses to drive in-file search. Setting the
// query is idempotent; next/prev advance the current match and scroll it into
// view. Calls made before the editor has mounted are buffered (see pendingRef).
export type EditorHandle = {
  setSearch: (query: string, caseSensitive: boolean) => void;
  searchNext: () => void;
  searchPrev: () => void;
  clearSearch: () => void;
  // Create a comment thread on the current selection (the same act as the
  // toolbar's Comment button). Read-only hosts use this: Crepe suppresses its
  // selection toolbar there, so they provide their own affordance and route
  // it here. Returns false when there's nothing usable selected.
  commentSelection: () => boolean;
  // Swap thread bodies in place (external meta change — a teammate's reply
  // arriving through sync). Caret-safe, history-free; see criticMark.ts.
  refreshThreadBodies: (bodies: Map<string, CommentEntry[]>) => void;
  // Copy the selection as its markdown source (*Copy as Markdown*,
  // clipboard.ts). What there is to say when nothing was copied comes
  // through onNotice.
  copyAsMarkdown: () => void;
  // Report the document's markdown NOW, through onChange. Edits normally
  // reach the host on the listener's own short debounce, so for a moment
  // after a keystroke the host's copy is behind; a host about to save, close
  // or decide anything on that copy calls this first. A no-op until the
  // editor has mounted (the mount reports the baseline itself).
  flushMarkdown: () => void;
  // The caret to the start of the note, as from the title above it.
  focusStart: () => void;
  // In the sheet shown: the note's selection put on the cells selected
  // here, so that going back to the note goes to the table. Called before
  // the host stops showing the sheet.
  returnToTable: () => void;
  // The selection brought into view, once the host has put the pane's
  // scroll where it keeps it: a cell of a table in the middle of the pane.
  revealSelection: () => void;
  // The editor takes the keys, its selection as it is. A host that changes
  // what the pane shows from outside the editor (a tab, a button of its
  // bar) calls this, so the next key is the editor's.
  focus: () => void;
  // Every column of the sheet shown made as wide as what it holds.
  fitSheetColumns: () => void;
  // A tool of the sheet shown, by the name its bar knows it by
  // (sheetTools.ts): a colour for what is selected, the table's stripes,
  // an alignment, something frozen or let go, a comment on the selected
  // cell, the next cell that holds one.
  sheetTool: (name: string) => void;
  // The editor's document as it stands, for a second view of the same note
  // to take up (`follow`). Null until the editor has mounted.
  document: () => unknown;
  // A read-only second view brought up to the document its note's own
  // editor holds: only what differs is replaced, so the view keeps its
  // place, its selection and the sheet it shows, and a long note is not
  // read and laid out again. False where it could not (not mounted yet, or
  // a document this editor cannot hold): the host makes the view again.
  follow: (document: unknown) => boolean;
  // Whether the note as its file and sidecar have it now reads in as
  // `mine`, a text this editor reported (`readsAs`, src/linkMark.ts): the
  // host's question when the file changed somewhere else. False until the
  // editor has mounted.
  readsAs: (disk: { markdown: string; links: LinkRecord[]; people: PersonRecord[] }, mine: string) => boolean;
};

// A table of the note shown as a sheet (tableSheet.ts): this editor laid
// out as one table and nothing else. The host keeps which tables are open
// as sheets and which one is in front, and hears what became of each. Read
// live, so a pane that gains or loses its note needs no new editor.
export type EditorSheets = {
  asked: SheetsAsked;
  onReport: (report: SheetReport) => void;
  // What the tools of the sheet shown show, for the bar over it; null
  // while the note is shown.
  onTools: (tools: SheetTools | null) => void;
  // A table was asked for as a sheet. Omit where this view opens none.
  onOpen?: (table: SheetTable, heading: string) => void;
  // A key asked to go back from the sheet shown to its table in the note.
  onLeave: () => void;
};

const NO_SHEETS: SheetsAsked = { open: [], shown: null, wrap: false };

// Markdown threads whose meta record lost its marker (deleted in another
// editor, an old revision restored): shown as orphan cards at the top of the
// rail — never silently dropped — with their mutations routed to the host
// (they live in the entity meta file, not in the document).
export type OrphanOps = {
  threads: { id: string; comments: CommentEntry[] }[];
  onReply: (id: string, author: string, body: string) => void;
  onDeleteThread: (id: string) => void;
  onDeleteReply: (id: string, index: number) => void;
  onUpdateBody: (id: string, index: number, body: string) => void;
};

type Props = {
  initialMarkdown: string;
  // The note's markdown, at mount and after each change. A host that reads
  // none of it (a second, read-only view of a note) leaves this out, and
  // the note is not written out for it.
  onChange?: (markdown: string) => void;
  onSearchState?: (info: SearchInfo) => void;
  onFocusChange?: (focused: boolean) => void;
  // Fires once the ProseMirror view exists with the full document rendered —
  // the earliest point DOM-level work (e.g. restoring scroll) can stick.
  onReady?: () => void;
  // Comments: who new comments/replies are attributed to (the app's device
  // identity — the same name sync history and presence use).
  commentAuthor?: string;
  // False hides the whole comment layer (rail, highlights, gutter) so the
  // document reads clean; the marks stay in the doc untouched.
  commentsVisible?: boolean;
  // Reports the doc's thread count (drives the tab-bar toggle).
  onCommentsCount?: (count: number) => void;
  // Asks the host to flip comments visible (creating a comment while hidden).
  onRequestShowComments?: () => void;
  // True renders the document read-only: typing, slash menu, and toolbar are
  // off, but selection and the whole comment layer still work (a read-only
  // view can still comment on a document it can't edit). Comment mutations
  // still dispatch — they go through the rail and commentSelection, not
  // through DOM editing.
  readOnly?: boolean;
  // Marker-less markdown threads from the entity meta file (see OrphanOps).
  orphans?: OrphanOps;
  // Persisted table column widths (entity meta `tcols` records). Read ONCE,
  // at mount: they are applied to the parsed document before the editor
  // state exists, so a later prop change is deliberately inert — nothing
  // should resize a table under the user's hands mid-session.
  tableWidths?: TableCols[];
  // Where this editor's live width set goes when it changes. Omit for views
  // that don't own the document (read-only mirrors, the unfocused pane) —
  // their resizes stay session-only. Unlike `tableWidths` this IS read
  // live, so a pane promoted without a remount starts persisting at once.
  onTableWidths?: (records: TableCols[]) => void;
  // The note's tables open as sheets, where the host keeps any.
  sheets?: EditorSheets;
  // A link the reader followed (clicked), href verbatim from the markdown —
  // see linkOpen.ts for which clicks count. Hosts route it: the desktop app
  // sends external URLs to the system browser and in-workspace paths to a tab;
  // a host without one opens a browser tab. In-document `#anchors` never arrive
  // here; the editor scrolls to them itself. Read-only views follow links too
  // — a published page is exactly where links matter most.
  onOpenLink?: LinkOpener;
  // Links to other documents (src/linkMark.ts): where this note is in its
  // workspace and the workspace's documents, read live; a change shows each
  // link where its file is now. Omit for a view with no place in one.
  links?: LinkContext;
  // The note's link records from its sidecar, read ONCE at mount, with
  // `initialMarkdown`. Markdown this editor wrote carries its own.
  linkRecords?: LinkRecord[];
  // The same of its person records (src/personNode.ts): whom each mention
  // in it means.
  personRecords?: PersonRecord[];
  // Whom a comment can mention (CommentsRail), read live. Omit where nobody
  // can be mentioned.
  railPeople?: RailPeople;
  // The documents a comment can link, and what its links go by
  // (CommentsRail), read live. Omit where the note is in no workspace.
  railLinks?: RailLinks;
  // The agents a comment can tag (CommentsRail), read live. Omit where a tag
  // calls nobody.
  railAgents?: RailAgents;
  // The reader posted a comment in this thread, or said one anew: written at
  // `at`, it says `body`, and said `was` before (empty for a new one).
  // Threads that left the document are the host's own (`orphans`).
  onSaid?: (said: { thread: string; at: number; body: string; was: string }) => void;
  // The editor showed its links anew for a change of `links` (a rename
  // while the note is open): its markdown now. Not an edit: the host takes
  // it as its baseline when nothing was unsaved before. The host's copy is
  // brought up to date through onChange first.
  onRelinked?: (markdown: string) => void;
  // ↑ on the note's first line, or Backspace in an empty first paragraph:
  // the caret leaves the note for the title above it. Omit where there is
  // no title to go to.
  onLeaveTop?: () => void;
  // Something the editor could not do, as a sentence for the person.
  onNotice?: (text: string) => void;
  // For an old version, read-only: the document's Markdown as it is now,
  // whose differences are marked in the version (versionChanges.ts), and
  // who is told what there was to mark. `now` null shows the version alone.
  changes?: { now: string | null; onShown: (changes: Changes) => void };
  // The platform's own Paste, at the selection (`Backend.paste`), for a
  // Paste chosen from a menu. Omit where there is none.
  paste?: () => Promise<void>;
  // The note's custom view (its `.view` file's text), and whether the
  // reader has it shown rather than the plain note. Omit for a note with
  // none. While a view Doklin can read is shown, the note's sections are
  // containers (viewSections.ts) and the view is drawn over them
  // (viewDraw.ts).
  view?: { text: string; shown: boolean } | null;
  // Where the host draws the note's title and its tags (noteHead.ts): put
  // first in the note, as every note has them. Omit where the note is shown
  // with neither.
  head?: NoteHead | null;
};


/** The address a note's picture is asked for at. A picture on the web is
 *  asked for as written. One named by a path is a file beside the note on
 *  the computer it was written on: pictures do not sync and nothing here
 *  reads one, so it is asked for nowhere and shows as its alt text. Left to
 *  the page it would be asked of whatever serves the page, which in a
 *  browser is the workspace's domain, at a request against its day each. */
const pictureAddress = (url: string): string => (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url) ? url : "data:,");

/** The slash menu's "Image, video or file", found by pdf and drive too.
 *  Crepe's menu matches what is typed against an entry's label and nothing
 *  else, and has no other words for one: so the label is its words as they
 *  show (a list of one, which the menu draws as its text), and the words it
 *  is found by where the menu lowers it to compare. */
const pickerLabel = Object.assign([PICKER_TITLE], {
  toLowerCase: () => [PICKER_TITLE, ...PICKER_ALSO].join(" ").toLowerCase(),
}) as unknown as string;

// The Drive's "image" mark, at the size and weight of Crepe's menu icons.
const pickerIcon = `
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.5 3.5h11v9h-11z M2.5 10l3-3 3 3 2-2 3 3" />
  </svg>
`;

function dispatchMeta(view: EditorView, meta: SearchMeta) {
  view.dispatch(view.state.tr.setMeta(searchKey, meta));
}

// Speech-bubble icon for the selection-toolbar "Comment" button. Crepe renders
// the toolbar icon from a raw SVG string (same as its built-in bold/italic).
const commentIcon = `
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  </svg>
`;

// Material "account_tree" — the slash menu's Diagram item, drawn in the same
// filled style as Crepe's built-in menu icons.
const diagramIcon = `
  <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor">
    <path d="M600-120v-120H440v-400h-80v120H80v-320h280v120h240v-120h280v320H600v-120h-80v320h80v-120h280v320H600Zm-440-520h120v-160H160v160Zm520 400h120v-160H680v160Zm0-400h120v-160H680v160ZM160-640Zm520 240Zm0-240Z"/>
  </svg>
`;

// Material "table" — the slash menu's Table item, as Crepe's own icons are
// drawn.
const tableIcon = `
  <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 0 24 24" width="24px" fill="currentColor">
    <path d="M20 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h15c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2Zm0 2v3H5V5h15Zm-5 14h-5v-9h5v9ZM5 10h3v9H5v-9Zm12 9v-9h3v9h-3Z"/>
  </svg>
`;

function infoOf(view: EditorView): SearchInfo {
  const s = getSearchState(view.state);
  return { count: s?.matches.length ?? 0, current: s?.current ?? 0 };
}

// Where a comment's card lines up: the top of its words, or, where a view
// hides them (a tab not shown, a closed section), of the nearest thing
// holding them that shows, so the card sits by the tabs or the heading.
function anchorTop(view: EditorView, pos: number): number {
  const field = fieldAt(view, pos);
  if (field) return field.view.coordsAtPos(field.offset).top;
  const { node } = view.domAtPos(pos);
  let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
  if (!el || el.getClientRects().length > 0) return view.coordsAtPos(pos).top;
  while (el && el !== view.dom && el.getClientRects().length === 0) el = el.parentElement;
  return (el ?? view.dom).getBoundingClientRect().top;
}

// Scroll a doc position into view WITHOUT touching the editor selection. Resolves
// the DOM node at the position and scrolls it; falls back silently if the
// position can't be mapped mid-edit.
function scrollPosIntoView(view: EditorView, pos: number) {
  try {
    const field = fieldAt(view, pos);
    const dom = field ? field.view.domAtPos(field.offset) : view.domAtPos(pos);
    const el =
      dom.node.nodeType === Node.TEXT_NODE
        ? dom.node.parentElement
        : (dom.node as HTMLElement);
    if (el) glideTo(el, "center");
  } catch {
    // position may be momentarily invalid mid-edit; ignore
  }
}

/* A sheet's cards beside the selected cell (CommentsRail's `beside`): how
   wide the rail is, how far a card stands from its cell, and how near the
   pane's edges it may come. */
const RAIL_WIDTH = 276;
const BESIDE_GAP = 6;
const BESIDE_EDGE = 8;

/** Where a note's cards stand, said on its pane: down a column beside the
 *  text (`has-comments`), or over it with their markers in a lane at the
 *  pane's edge (`has-comment-lane`, commentsRoom.ts). A sheet's cards stand
 *  beside its cell: its rules are its own (`is-sheet`), whatever the pane's
 *  width. */
function placeCards(wrap: HTMLElement, shown: boolean, sheet: boolean, over: boolean) {
  wrap.classList.toggle("has-comments", shown && (sheet || !over));
  wrap.classList.toggle("has-comment-lane", shown && !sheet && over);
}

/** Whether two lists of cards are the same threads at the same place. */
const sameCards = (a: RailThread[], b: RailThread[]): boolean =>
  a.length === b.length && a.every((t, i) => t.id === b[i].id && t.comments === b[i].comments && t.anchorTop === b[i].anchorTop);

/**
 * Whether there is a selection in the editor's state, after taking in the
 * page's own: a read-only editor may not have folded the DOM selection into
 * its state (that tracking rides focus), so it is mapped in here.
 */
function selectionInState(view: EditorView): boolean {
  if (!view.state.selection.empty) return true;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!view.dom.contains(range.commonAncestorContainer)) return false;
  let from: number;
  let to: number;
  try {
    const a = view.posAtDOM(range.startContainer, range.startOffset);
    const b = view.posAtDOM(range.endContainer, range.endOffset);
    from = Math.min(a, b);
    to = Math.max(a, b);
  } catch {
    return false;
  }
  if (from === to) return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
  return true;
}

// The find's current match, brought into view. A note's selection is left
// alone; a sheet goes to the match's cell (`goToCell`).
function scrollToCurrent(view: EditorView) {
  const s = getSearchState(view.state);
  if (!s || s.matches.length === 0) return;
  const m = s.matches[s.current];
  if (m && !goToCell(view, m.from)) scrollPosIntoView(view, m.from);
}

/** Show what differs from the document now in an old version of it. */
function markChanges(ctx: Ctx, view: EditorView, changes: Props["changes"]) {
  if (!changes) return;
  const shown = showChanges(ctx, view, changes.now);
  if (shown) changes.onShown(shown);
}

const MilkdownInner = forwardRef<EditorHandle, Props>(function MilkdownInner(
  {
    initialMarkdown,
    onChange,
    onSearchState,
    onFocusChange,
    onReady,
    commentAuthor = "",
    commentsVisible = true,
    onCommentsCount,
    onRequestShowComments,
    readOnly = false,
    orphans,
    tableWidths,
    onTableWidths,
    sheets,
    onOpenLink,
    links,
    linkRecords,
    personRecords,
    railPeople,
    railAgents,
    onSaid,
    railLinks,
    onRelinked,
    onLeaveTop,
    onNotice,
    changes,
    paste,
    view: customView,
    head,
  },
  ref,
) {
  const viewRef = useRef<EditorView | null>(null);
  const crepeRef = useRef<Crepe | null>(null);
  // The scroll container this editor lives in, captured while mounted. The
  // unmount cleanup must address exactly this wrap — by unmount time the
  // editor DOM is detached (closest() finds nothing), and with split panes a
  // global .editor-wrap query could hit the OTHER pane.
  const wrapRef = useRef<HTMLElement | null>(null);
  // A search request that arrived before the editor mounted (e.g. opening a
  // workspace-search result remounts the editor, then the query is applied).
  const pendingRef = useRef<{ query: string; caseSensitive: boolean } | null>(null);
  // Callbacks captured in the (run-once) editor factory must read the latest
  // prop, so route them through refs.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSearchStateRef = useRef(onSearchState);
  onSearchStateRef.current = onSearchState;
  const onFocusChangeRef = useRef(onFocusChange);
  onFocusChangeRef.current = onFocusChange;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onSaidRef = useRef(onSaid);
  onSaidRef.current = onSaid;
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  const changesRef = useRef(changes);
  changesRef.current = changes;
  // The picker that puts a Drive file into the note, under the caret
  // (DriveEmbedPicker.tsx).
  const [filePick, setFilePick] = useState<{ view: EditorView; at: { left: number; top: number; bottom: number } } | null>(null);
  const openFilePick = useCallback((view: EditorView) => {
    const at = view.coordsAtPos(view.state.selection.from);
    setFilePick({ view, at: { left: at.left, top: at.top, bottom: at.bottom } });
  }, []);

  // Right-side comment rail state. `threads` is derived from the doc's marks
  // on every update; activeId/editing are transient UI state keyed by a
  // thread's stable id, so they survive edits elsewhere in the document.
  const [threads, setThreads] = useState<RailThread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditTarget>(null);
  // In a sheet the cards are those of one cell, and stand beside it
  // (sheetTools.ts): where, and how far down the pane shows. Null in the
  // note, whose rail is at the pane's edge.
  const [beside, setBeside] = useState<{ left: number; floor: number } | null>(null);
  // The cell whose comments the sheet last showed: -1 for none.
  const besideCellRef = useRef(-1);
  // The note's cards lie over it, the pane leaving no room beside the text
  // for their column (commentsRoom.ts): a lane of markers at the pane's
  // edge, and the open thread's card over the text. Said on the pane at
  // once, as the pane's size or the zoom changes (`placeCards`), and to the
  // rail through `cardsOver`. `countRef` is how many threads the rail has.
  const [cardsOver, setCardsOver] = useState(false);
  const cardsOverRef = useRef(false);
  const countRef = useRef(0);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const stopRoomRef = useRef<(() => void) | null>(null);
  // Bumped on the rail's tick (every update, resize, comment layer change):
  // the outline re-reads the headings and re-measures its place on it.
  const [outlineTick, setOutlineTick] = useState(0);
  const getView = useCallback(() => viewRef.current, []);
  // The callout type picker, open under one callout's title. `pickClosed`
  // remembers the title a press just closed it from, so that press's own
  // click (on the title) doesn't open it again: a click on the title toggles.
  const [pick, setPick] = useState<CalloutPickDetail | null>(null);
  // A table's menu while one is open, and the editor it acts on.
  const [tableMenu, setTableMenu] = useState<{ ask: TableMenuAsk; view: EditorView; ctx: Ctx } | null>(null);
  const pickClosed = useRef<{ anchor: HTMLElement; at: number } | null>(null);
  // The pending recompute tick: rAF while the window paints, a timeout when
  // it's hidden (rAF never fires in hidden windows, and the rail must not
  // stall until the next paint).
  const rafRef = useRef<{ kind: "raf" | "timeout"; id: number } | null>(null);
  const contentObserverRef = useRef<ResizeObserver | null>(null);
  // Latest comment props for the run-once editor closures.
  const authorRef = useRef(commentAuthor);
  authorRef.current = commentAuthor;
  const visibleRef = useRef(commentsVisible);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const onCommentsCountRef = useRef(onCommentsCount);
  onCommentsCountRef.current = onCommentsCount;
  const onRequestShowCommentsRef = useRef(onRequestShowComments);
  onRequestShowCommentsRef.current = onRequestShowComments;
  const orphansRef = useRef(orphans);
  orphansRef.current = orphans;
  const onTableWidthsRef = useRef(onTableWidths);
  onTableWidthsRef.current = onTableWidths;
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;
  // The view drawn: one Doklin can read, while it is shown. Read once for
  // each text it is given.
  const viewText = customView?.text;
  const viewOn = customView?.shown === true;
  const drawn = useMemo((): View | null => {
    if (!viewOn || viewText === undefined) return null;
    const read = readView(viewText);
    return read.ok ? read.view : null;
  }, [viewText, viewOn]);
  const drawnRef = useRef(drawn);
  drawnRef.current = drawn;
  const headRef = useRef(head ?? null);
  headRef.current = head ?? null;
  const onOpenLinkRef = useRef(onOpenLink);
  onOpenLinkRef.current = onOpenLink;
  // A comment's links go where the note's own do.
  const railLinksOpen = useMemo(
    (): RailLinks | undefined =>
      railLinks && {
        ...railLinks,
        onOpen: (link, newTab) =>
          (onOpenLinkRef.current ?? openInBrowserTab)(linkToFollow(railLinks.from, link), { closed: link.closed, newTab }),
      },
    [railLinks],
  );
  const linksRef = useRef(links ?? NO_LINKS);
  const onRelinkedRef = useRef(onRelinked);
  onRelinkedRef.current = onRelinked;
  const onLeaveTopRef = useRef(onLeaveTop);
  onLeaveTopRef.current = onLeaveTop;

  const report = () => {
    const view = viewRef.current;
    if (view) onSearchStateRef.current?.(infoOf(view));
  };
  // The note's markdown to the host, written out only for one that listens.
  const tell = (crepe: Crepe) => {
    if (onChangeRef.current) onChangeRef.current(crepe.getMarkdown());
  };

  // The card over the note put away (CommentsRail's `over`): what was
  // written in it has been kept or let go by its box's blur.
  const onCloseOver = useCallback(() => {
    const view = viewRef.current;
    if (view) setActiveThread(view, null);
    setActiveId(null);
    setEditing(null);
  }, []);
  // Presses in the note's text are its own: a click opens the card of the
  // words under it and closes the one open elsewhere (below).
  const noteRef = useRef<HTMLElement | null>(null);
  const over = useMemo(() => ({ onClose: onCloseOver, own: noteRef }), [onCloseOver]);
  // Esc in the note: a card lies over it and is open.
  const closeOverRef = useRef<() => boolean>(() => false);
  closeOverRef.current = () => {
    const view = viewRef.current;
    if (!cardsOverRef.current || activeIdRef.current === null || !view || showsSheet(view.state)) return false;
    onCloseOver();
    return true;
  };

  // Rebuild the rail from the document: scan the comment marks, group them
  // into threads, and position each card at its first anchor's vertical
  // offset (in the scroll container's content space, so cards translate with
  // scroll). Overlap stacking happens in the rail, with measured heights.
  // Also the janitor for transient state: active/editing ids whose thread
  // vanished (deleted, cut, undone) are dropped here. rAF-debounced because
  // it runs on every editor update.
  const recompute = useCallback(() => {
    if (rafRef.current != null) return;
    const run = () => {
      rafRef.current = null;
      const view = viewRef.current;
      const wrap = view?.dom.closest(".editor-wrap") as HTMLElement | null;
      if (!view || !wrap) {
        setOutlineTick((t) => t + 1);
        setThreads([]);
        onCommentsCountRef.current?.(0);
        return;
      }
      const wrapRect = wrap.getBoundingClientRect();
      const items: RailThread[] = [];
      // Orphaned meta threads (marker gone) lead the rail, pinned to the top
      // — same presentation as the html view's unresolvable anchors.
      const inDoc = collectThreads(view.state.doc);
      const docIds = new Set(inDoc.map((t) => t.id));
      for (const o of orphansRef.current?.threads ?? []) {
        if (docIds.has(o.id)) continue; // its marker is back (undo, paste)
        items.push({ id: o.id, comments: o.comments, anchorTop: 0, orphaned: true });
      }
      const count = items.length + inDoc.length;
      const sheet = showsSheet(view.state);
      countRef.current = count;
      placeCards(wrap, count > 0 && visibleRef.current, sheet, cardsOverRef.current);
      onCommentsCountRef.current?.(count);
      if (sheet) {
        // A sheet shows the comments of one cell, beside it: the cell that
        // shows all it holds. To its right where the pane has the room,
        // else to its left, else under it; and no further down than the
        // pane shows, so the card is whole without scrolling.
        const cell = visibleRef.current ? commentCell(view.state) : -1;
        const dom = cell >= 0 ? view.nodeDOM(cell) : null;
        const here = dom instanceof HTMLElement ? threadsIn(view.state.doc, cell) : [];
        let place: { left: number; floor: number } | null = null;
        let cards: RailThread[] = [];
        if (here.length > 0) {
          const at = (dom as HTMLElement).getBoundingClientRect();
          const room = wrap.clientWidth;
          const right = at.right - wrapRect.left + BESIDE_GAP;
          const left = at.left - wrapRect.left - BESIDE_GAP - RAIL_WIDTH;
          const side = right + RAIL_WIDTH <= room - BESIDE_EDGE ? right : left >= BESIDE_EDGE ? left : null;
          const top = (side === null ? at.bottom + BESIDE_GAP : at.top) - wrapRect.top + wrap.scrollTop;
          place = {
            left: (side ?? Math.max(BESIDE_EDGE, room - BESIDE_EDGE - RAIL_WIDTH)) + wrap.scrollLeft,
            floor: wrap.scrollTop + wrap.clientHeight,
          };
          cards = here.map((t) => ({ id: t.id, comments: t.comments, anchorTop: top }));
        }
        // The cell's first comment is the one open, until another of the
        // same cell is picked.
        const ids = cards.map((t) => t.id);
        const now = criticActiveKey.getState(view.state)?.id ?? null;
        const next = now && ids.includes(now) && cell === besideCellRef.current ? now : (ids[0] ?? null);
        besideCellRef.current = cell;
        if (next !== now) setActiveThread(view, next);
        setActiveId(next);
        setBeside((was) => (was && place && was.left === place.left && was.floor === place.floor ? was : place));
        setThreads((was) => (sameCards(was, cards) ? was : cards));
        setEditing((e) => {
          if (!e) return e;
          const t = cards.find((x) => x.id === e.id);
          return t && e.index < t.comments.length ? e : null;
        });
        return;
      }
      besideCellRef.current = -1;
      setBeside(null);
      setOutlineTick((t) => t + 1);
      for (const t of inDoc) {
        let top: number;
        try {
          top = anchorTop(view, t.ranges[0].from) - wrapRect.top + wrap.scrollTop;
        } catch {
          // position momentarily unmappable mid-edit; keep doc order
          top = items.length > 0 ? items[items.length - 1].anchorTop + 1 : 0;
        }
        items.push({ id: t.id, comments: t.comments, anchorTop: top });
      }
      setThreads(items);
      setActiveId((a) => (a != null && !items.some((t) => t.id === a) ? null : a));
      setEditing((e) => {
        if (!e) return e;
        const t = items.find((x) => x.id === e.id);
        return t && e.index < t.comments.length ? e : null;
      });
    };
    rafRef.current = document.hidden
      ? { kind: "timeout", id: window.setTimeout(run, 32) }
      : { kind: "raf", id: requestAnimationFrame(run) };
  }, []);

  // Create a comment thread from the current selection and open its (empty)
  // card for typing. Routed through a ref so the run-once toolbar handler
  // calls the latest copy.
  const createCommentRef = useRef<(view: EditorView) => void>(() => {});
  createCommentRef.current = (view: EditorView) => {
    // In a sheet a comment goes on a cell (`commentPlace`): on the words
    // selected in the one being typed in, else on all the words of the one
    // the selection started in, which is then the cell selected, so its
    // card opens beside it.
    const sheet = showsSheet(view.state);
    const place = sheet ? commentPlace(view.state) : null;
    if (sheet && !place) {
      onNoticeRef.current?.("A comment goes on words, and this cell has none.");
      return;
    }
    onRequestShowCommentsRef.current?.();
    const id = createThread(view, authorRef.current, place ?? undefined);
    if (!id) return;
    if (place) {
      if (view.state.selection instanceof CellSelection) {
        view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, place.cell)));
      }
      besideCellRef.current = place.cell;
    }
    setActiveThread(view, id);
    setActiveId(id);
    setEditing({ id, index: 0 });
    recompute();
  };

  useEditor((root) => {
    // A table is this app's own (tables.ts), from its frame to its entry in
    // the slash menu below: crepeParts.ts has no table.
    const crepe = makeCrepe({
      root,
      defaultValue: initialMarkdown,
      featureConfigs: {
        // Syntax colours from the theme's tokens instead of One Dark
        // (codeTheme.ts); a scrollbar only under code wider than its block
        // (codeScroll.ts).
        [CrepeFeature.CodeMirror]: { theme: codeTheme, extensions: [codeScroll] },
        [CrepeFeature.ImageBlock]: { proxyDomURL: pictureAddress },
        placeholder: {
          text: "Type / for commands…",
          mode: "doc",
        },
        toolbar: {
          // Add a "Comment" button to the selection toolbar (its own group so we
          // don't depend on a built-in group key).
          buildToolbar: (builder) => {
            // The toolbar draws its buttons again at every change of the
            // selection, shown or not, and a button's state looks at every
            // range selected: 0.8 s more to select a whole 12,000-cell sheet.
            // It shows only on selected text, so a state is worked out only
            // then.
            for (const group of builder.build()) {
              for (const item of group.items) {
                const active = item.active;
                item.active = (ctx) => {
                  const { selection } = ctx.get(editorViewCtx).state;
                  return selection instanceof TextSelection && !selection.empty && active(ctx);
                };
              }
            }
            builder.addGroup("critic-markup", "Comment").addItem("comment", {
              icon: commentIcon,
              active: () => false,
              onRun: (ctx) => createCommentRef.current(ctx.get(editorViewCtx)),
            });
          },
        },
        "block-edit": {
          // Beside what shows of a block, in the note's side padding: a
          // table's handle is beside the table, never on it (blockHandle.ts).
          blockHandle: { getPosition: besideBlock, getOffset: besideGap },
          // Crepe's own Image entry makes a picture from an address or a
          // file of this device: a note's files are the Drive's (below).
          advancedGroup: { image: null },
          buildMenu: (builder) => {
            // "/callout" → a Note (callout.ts); the title picks another kind.
            builder.getGroup("text").addItem("callout", {
              label: "Callout",
              icon: calloutMenuIcon,
              onRun: (ctx) => runInsertCallout(ctx),
            });
            // "/table" → a table of three columns and three rows, the caret
            // in its first cell (tableCommands.ts). It sits where Crepe's
            // own entry did, after Code.
            const advanced = builder.getGroup("advanced");
            // "/image", "/video", "/file", "/pdf", "/drive" → the picker at
            // the caret, where there is a Drive to pick from.
            if (driveLinks.home()) {
              advanced.addItem("image", {
                label: pickerLabel,
                icon: pickerIcon,
                onRun: (ctx) => {
                  ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
                  openFilePick(ctx.get(editorViewCtx));
                },
              });
              advanced.group.items.unshift(...advanced.group.items.splice(-1));
            }
            advanced.addItem("table", {
              label: "Table",
              icon: tableIcon,
              onRun: (ctx) => {
                ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
                const view = ctx.get(editorViewCtx);
                insertTable()(view.state, view.dispatch);
              },
            });
            const entries = advanced.group.items;
            const code = entries.findIndex((entry) => entry.key === "code");
            if (code >= 0) entries.splice(code + 1, 0, ...entries.splice(-1));
            // "/diagram" → a ```mermaid code block; its preview panel draws the
            // flowchart live (see the codeBlockConfig update below).
            builder.getGroup("advanced").addItem("diagram", {
              label: "Diagram",
              icon: diagramIcon,
              onRun: (ctx) => {
                const commands = ctx.get(commandsCtx);
                commands.call(clearTextInCurrentBlockCommand.key);
                commands.call(addBlockTypeCommand.key, {
                  nodeType: codeBlockSchema.type(ctx),
                  attrs: { language: "mermaid" },
                });
              },
            });
          },
        },
      },
    });
    // Figure blocks: put "mermaid" and "svg" in the code block's language
    // picker and chain their renderers in front of the stock preview handlers
    // (LaTeX et al) — registered after the Crepe constructor, so `prev`
    // already carries the feature-installed chain. Rendering itself lives in
    // flowchartBlock.ts (lay out and draw; a big flowchart answers after a
    // pause) and drawing.ts (sanitize and show).
    crepe.editor.config((ctx) => {
      // Crepe's existing toolbar stays next to the document. Position it
      // from the focused inline view after that view applies the transaction.
      // All toolbar actions still target the original editorViewCtx.
      const toolbar = "CREPE_TOOLBAR_TOOLTIP_SPEC";
      if (ctx.isInjected(toolbar)) ctx.update<PluginSpec<unknown>, string>(toolbar, (spec) => ({
        ...spec,
        view(outer) {
          const native = spec.view!(outer);
          return {
            update(view, prev) {
              const inner = fieldAt(view, view.state.selection.head)?.view;
              if (!inner?.hasFocus()) return native.update?.(view, prev);
              queueMicrotask(() => {
                if (!view.isDestroyed && !inner.isDestroyed && inner.hasFocus()) native.update?.(inner, prev);
              });
            },
            destroy: () => native.destroy?.(),
          };
        },
      }));
      ctx.update(codeBlockConfig.key, (prev) => ({
        ...prev,
        languages: [...prev.languages, mermaidLanguage, drawingLanguage(prev.languages)],
        previewLoading: FLOWCHART_PREVIEW_WAITING,
        renderPreview: (language, content, applyPreview) => {
          if (isDrawingLanguage(language)) {
            if (!content.trim()) return null;
            return drawingPreview(content);
          }
          if (isMermaidLanguage(language)) {
            if (!content.trim()) return null;
            return flowchartPreview(content, FRAME, applyPreview);
          }
          return prev.renderPreview(language, content, applyPreview);
        },
      }));
    });
    // The comment mark + its remark round-trip must be registered together.
    // Spread each composable into its underlying MilkdownPlugins.
    crepe.editor.use([...criticCommentSchema, ...criticRemark]);
    // Hard-wrapped inline code spans: collapse the source newline to a space
    // at parse time so the code pill doesn't render as a stacked two-line box
    // (see inlineCodeNewlines.ts).
    crepe.editor.use([...inlineCodeNewlines]);
    // Callouts: GitHub's `> [!NOTE]` alerts as a block (callout.ts).
    crepe.editor.use(calloutPlugins);
    // The note written back as it was written: a block nobody edited as
    // the file had it, an edited one in the note's own spelling
    // (asWritten.ts).
    crepe.editor.use(asWritten).config(configureAsWritten);
    // Crepe's block handle stays off the blocks inside a callout, as it
    // stays off those inside a quote: the callout is the block it moves.
    crepe.editor.config((ctx) => {
      ctx.update(blockConfig.key, (prev) => ({
        filterNodes: (pos, node) => {
          for (let d = pos.depth; d > 0; d--) if (pos.node(d).type.name === CALLOUT_NODE) return false;
          return prev.filterNodes(pos, node);
        },
      }));
    });
    crepe.editor.use(searchPlugin);
    // Links to documents and the `@` list (linkMark.ts, mentionMenu.ts). The
    // context and the note's records are in place before the document is
    // parsed, which is what shows each link where its file is now.
    crepe.editor.use(linkPlugins);
    crepe.editor.use(mentionPlugin);
    // Drive files in the note (driveEmbedView.ts), after the links.
    crepe.editor.use(driveEmbedPlugins(() => ({ pick: openFilePick, notice: (text) => onNoticeRef.current?.(text) })));
    // Part names in every note, and a note's sections while its view is
    // shown (viewSections.ts). After every other plugin that reads the
    // Markdown, so a part names a block as the note finally has it (a
    // callout, an embed) and the records line is taken off first.
    crepe.editor.use(viewSections).config(configureSections);
    crepe.editor
      .use(viewDrawPlugin(() => recompute()))
      .use(viewValuesPlugin)
      .use(noteHeadPlugin)
      .use(versionChangesPlugin);
    crepe.editor.config((ctx) => {
      configureLinkMark(ctx);
      configureClipboard(ctx);
      configureNotePaste(ctx);
      configureEmbedPaste(ctx);
      ctx.set(linkContextCtx.key, linksRef.current);
      setNoteRecords(ctx, { links: linkRecords ?? [], people: personRecords ?? [] });
    });
    // Click-to-follow for links (linkOpen.ts). Registered for read-only views
    // too — following a link is reading, not editing. Hosts that don't say
    // where links go get a browser tab.
    crepe.editor.use(linkOpenPlugin(() => onOpenLinkRef.current ?? openInBrowserTab));
    crepe.editor.use(criticActivePlugin);
    // What a copy, a cut and a drag hold (clipboard.ts).
    crepe.editor.use(copyPlugin);
    // Tables (tables.ts), after the clipboard rules above: a paste into a
    // table is asked about before them. The widths are the prop's from THIS
    // render (mount-time by definition), and what the editor reports goes
    // through the ref, so the callback can come and go with the pane's
    // ownership of the document.
    setUpTables(crepe.editor, {
      widths: { initial: tableWidths ?? [], sink: () => onTableWidthsRef.current ?? null },
      grips: "pointer",
      slashMenu: true,
      sheets: {
        asked: () => sheetsRef.current?.asked ?? NO_SHEETS,
        report: (report) => sheetsRef.current?.onReport(report),
        open: () => sheetsRef.current?.onOpen ?? null,
        opens: "tab",
        leave: () => sheetsRef.current?.onLeave(),
        tools: (tools) => sheetsRef.current?.onTools(tools),
      },
    });
    crepe.editor.config(markHeadings).use(firstBlockPlugin);
    // Esc in the note puts away the card that lies over it.
    crepe.editor.use(criticEscapePlugin(() => closeOverRef.current()));
    // Last, so the menus and the editor's own keys have them first.
    crepe.editor.use(leaveTopPlugin(() => onLeaveTopRef.current));
    crepeRef.current = crepe;
    // No view until THIS editor mounts: a view left over from an instance
    // this one replaces is not ours to drive (flushMarkdown would ask the
    // new editor for a document it does not have yet).
    viewRef.current = null;
    // Crepe's readonly flag silences its own chrome (toolbar, slash menu,
    // block handle); the editable prop installed at mount keeps ProseMirror
    // itself from accepting input.
    if (readOnlyRef.current) crepe.setReadonly(true);
    crepe.on((api) => {
      api.mounted((ctx) => {
        const view = ctx.get(editorViewCtx);
        viewRef.current = view;
        noteRef.current = view.dom;
        view.setProps({ editable: () => !readOnlyRef.current });
        // The host's sheets as they are now, were they changed while the
        // editor was being made.
        askSheets(view, sheetsRef.current?.asked ?? NO_SHEETS);
        // The note's view as the host has it now: folded into sections
        // and drawn when it is shown. The Markdown is the same either way.
        showView(view, drawnRef.current);
        // The title and tags, unless another editor replaced this one
        // while it was being made: they are that one's now.
        if (crepeRef.current === crepe) showHead(view, headRef.current);
        // Links moved while the editor was being made: shown where they
        // are now before the baseline below, so opening writes nothing.
        if (ctx.get(linkContextCtx.key) !== linksRef.current) {
          ctx.set(linkContextCtx.key, linksRef.current);
          relinkDocument(view, linksRef.current);
        }
        // Emit the mounted doc's serialization as the baseline. A change is
        // reported on edit transactions only — never on mount — so without this the
        // host would mistake the first real edit (e.g. a paste into a fresh
        // untitled note) for the load-normalization baseline and never autosave it.
        tell(crepe);
        markChanges(ctx, view, changesRef.current);
        // Host visibility into editor focus.
        view.dom.addEventListener("focus", () => onFocusChangeRef.current?.(true));
        view.dom.addEventListener("blur", () => onFocusChangeRef.current?.(false));
        const pending = pendingRef.current;
        if (pending) {
          pendingRef.current = null;
          dispatchMeta(view, { kind: "set", ...pending });
          scrollToCurrent(view);
        }
        // Clicking a highlighted anchor activates its thread in the rail;
        // clicking anywhere else in the document deselects.
        view.dom.addEventListener("click", (e) => {
          const v = viewRef.current;
          if (!v || !visibleRef.current) return;
          const at = fieldHit(e) ?? v.posAtCoords({ left: e.clientX, top: e.clientY });
          if (!at) return;
          const hit = collectThreads(v.state.doc).find((t) =>
            t.ranges.some((r) => at.pos >= r.from && at.pos < r.to),
          );
          if (hit) {
            setActiveThread(v, hit.id);
            setActiveId(hit.id);
            // In a sheet: of its cell's comments, this is the one open.
            besideCellRef.current = commentCell(v.state);
          } else if (!showsSheet(v.state) && (criticActiveKey.getState(v.state)?.id || activeIdRef.current !== null)) {
            // A sheet's selected cell keeps its comment open: the press
            // that selects a cell is no press beside the comment.
            setActiveThread(v, null);
            setActiveId(null);
          }
        });
        // A table's grip, or a right-click in a cell, asks for a menu; a
        // null says the one open has been overtaken.
        view.dom.addEventListener(TABLE_MENU_EVENT, (e) => {
          const ask = (e as CustomEvent<TableMenuAsk | null>).detail;
          setTableMenu(ask && { ask, view, ctx });
        });
        // A callout's title asks for the type picker.
        view.dom.addEventListener(CALLOUT_PICK_EVENT, (e) => {
          const detail = (e as CustomEvent<CalloutPickDetail>).detail;
          const closed = pickClosed.current;
          pickClosed.current = null;
          if (closed && closed.anchor === detail.anchor && Date.now() - closed.at < 400) return;
          setPick(detail);
        });
        // Content height changes without an edit transaction (image loads,
        // fonts) move the anchors — keep the rail aligned.
        const observer = new ResizeObserver(() => recompute());
        observer.observe(view.dom);
        contentObserverRef.current = observer;
        wrapRef.current = view.dom.closest(".editor-wrap") as HTMLElement | null;
        wrapRef.current?.classList.toggle("comments-off", !visibleRef.current);
        // The room for the cards: said on the pane before it is painted, so
        // the text is never one frame squeezed. The rail follows when React
        // next renders (a frame later); until then the rail drawn for the
        // other place is not shown (App.css). Never rendered here and now:
        // this is an observer's callback, and a render forced in it would
        // bring every update the app has waiting (the split's divider one
        // step further), a change the page cannot deliver this round
        // (commentsRoom.ts).
        const wrap = wrapRef.current;
        if (wrap) {
          stopRoomRef.current?.();
          const room = watchCardsRoom(wrap, (beside) => {
            cardsOverRef.current = !beside;
            const v = viewRef.current;
            placeCards(wrap, countRef.current > 0 && visibleRef.current, !!v && showsSheet(v.state), !beside);
            setCardsOver(!beside);
            recompute();
          });
          stopRoomRef.current = room.stop;
          cardsOverRef.current = !room.beside;
          setCardsOver(!room.beside);
        }
        report();
        recompute();
        onReadyRef.current?.();
      });
      // The document changed: keep the search count and the comment rail
      // fresh, and report the text. Milkdown calls this 200ms after the last
      // change, and never for an editor destroyed in the meantime: a host
      // that wanted its text took it before letting it go (flushMarkdown).
      api.updated(() => {
        report();
        recompute();
        tell(crepe);
      });
      // A sheet's cards are those of the selected cell: another cell
      // selected is other cards. The note's rail holds every comment
      // wherever the selection is.
      api.selectionUpdated(() => {
        const view = viewRef.current;
        if (view && crepe.editor.status === EditorStatus.Created && showsSheet(view.state)) recompute();
      });
    });
    return crepe;
  }, []);

  // The editor width (and thus card anchor positions) changes on window resize.
  useEffect(() => {
    const onResize = () => recompute();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [recompute]);

  // A new place for the note or a new list of documents: show each link
  // where its file is now. The host hears the text as it stood first, so the
  // relinked text is never mistaken for an edit, then hears that. What the
  // editor writes for a link goes by the documents it knows, so "as it
  // stood" is said before it knows the new ones.
  useEffect(() => {
    const next = links ?? NO_LINKS;
    if (linksRef.current === next) return;
    linksRef.current = next;
    const crepe = crepeRef.current;
    const view = viewRef.current;
    if (!crepe || !view) return; // not mounted yet: the mount reads the ref
    tell(crepe);
    crepe.editor.ctx.set(linkContextCtx.key, next);
    if (relinkDocument(view, next)) onRelinkedRef.current?.(crepe.getMarkdown());
  }, [links]);

  // The view came, went, changed, or the reader chose the plain note or
  // the view: the note folds or unfolds, keeping its caret and history,
  // and the view is drawn or taken off.
  useEffect(() => {
    const view = viewRef.current;
    if (view) showView(view, drawn);
  }, [drawn]);

  // The document changed while an old version of it is read, or its
  // differences are to be shown or not.
  const changedNow = changes?.now;
  useEffect(() => {
    const view = viewRef.current;
    if (view && crepeRef.current) markChanges(crepeRef.current.editor.ctx, view, changesRef.current);
  }, [changedNow]);

  // The host's title and tags came or went (a sheet shown in the note's
  // place has neither).
  useEffect(() => {
    const view = viewRef.current;
    if (view) showHead(view, head ?? null);
  }, [head]);

  // An editor that goes takes the title and tags out as it goes: its view
  // lives on out of the page until Milkdown has destroyed it.
  useLayoutEffect(
    () => () => {
      const gone = viewRef.current;
      if (gone) showHead(gone, null);
    },
    [],
  );

  // The host opened, closed or showed a sheet, or changed Wrap: the editor
  // takes that up before the change is painted, so the pane is never one
  // frame of the note laid out as a sheet's pane.
  const asked = sheets?.asked ?? NO_SHEETS;
  const askedKey = `${asked.shown ?? ""}|${asked.wrap}|${asked.open.map((sheet) => sheet.id).join(",")}`;
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    askSheets(view, sheetsRef.current?.asked ?? NO_SHEETS);
    // A find looks through what is shown (searchPlugin.ts): its count is
    // the note's, or the sheet's table's.
    report();
    // And the cards are the note's, or the sheet's selected cell's.
    recompute();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `report` reads refs, `recompute` never changes
  }, [askedKey]);
  const sheetShown = asked.shown !== null;

  // Apply readOnly flips after mount (the ref keeps the editable prop
  // current; setProps forces ProseMirror to re-consult it). A flip also
  // re-reports the rail: the split view promotes/demotes a pane by flipping
  // readOnly, and the incoming host callbacks (comment count) need a fresh
  // report even though no transaction happened.
  useEffect(() => {
    crepeRef.current?.setReadonly(readOnly);
    viewRef.current?.setProps({});
    recompute();
  }, [readOnly, recompute]);

  // Show/hide the comment layer. Hiding clears the selection (no invisible
  // active highlight) and drops the gutter; the marks themselves are
  // untouched — the doc just reads clean.
  useEffect(() => {
    visibleRef.current = commentsVisible;
    const view = viewRef.current;
    const wrap = view?.dom.closest(".editor-wrap") as HTMLElement | null;
    wrap?.classList.toggle("comments-off", !commentsVisible);
    if (!commentsVisible) {
      if (view) setActiveThread(view, null);
      setActiveId(null);
      setEditing(null);
    }
    recompute();
  }, [commentsVisible, recompute]);

  // Drop the reserved gutter when this editor unmounts (e.g. closing the last
  // tab) so the welcome screen isn't left with a phantom right margin. Scoped
  // to OUR wrap (resolved from the mounted view) — with split panes there can
  // be two .editor-wrap elements, and a global query would strip the other
  // pane's gutter.
  useEffect(() => {
    return () => {
      const wrap = wrapRef.current ?? document.querySelector(".editor-wrap");
      wrap?.classList.remove("has-comments", "has-comment-lane", "comments-off");
      contentObserverRef.current?.disconnect();
      stopRoomRef.current?.();
      stopRoomRef.current = null;
      const pending = rafRef.current;
      if (pending) {
        if (pending.kind === "raf") cancelAnimationFrame(pending.id);
        else clearTimeout(pending.id);
        // Clear the handle, or the next recompute() thinks a tick is still
        // pending and skips — under StrictMode's dev-only effect replay this
        // wedged the rail empty for the whole session.
        rafRef.current = null;
      }
    };
  }, []);

  // Rail callbacks. All of them resolve the thread from the CURRENT doc by
  // its stable id at dispatch time, so stale rail state can never touch the
  // wrong text. Ids the doc doesn't know are orphaned meta threads — their
  // mutations route to the host (they live in the meta file, not the doc).
  const orphanOf = useCallback((id: string) => {
    return orphansRef.current?.threads.find((t) => t.id === id) ?? null;
  }, []);

  const onActivate = useCallback((id: string) => {
    const view = viewRef.current;
    if (!view) return;
    const t = getThread(view.state, id);
    if (!t) {
      if (orphanOf(id)) setActiveId(id); // nothing to highlight or scroll to
      return;
    }
    setActiveThread(view, id);
    setActiveId(id);
    scrollPosIntoView(view, t.ranges[0].from);
  }, [orphanOf]);

  const onStartEdit = useCallback((id: string, index: number) => {
    const view = viewRef.current;
    if (view && getThread(view.state, id)) setActiveThread(view, id);
    setActiveId(id);
    setEditing({ id, index });
  }, []);

  // The host is told what a comment says once the document does.
  const said = useCallback((id: string, index: number, was: string) => {
    const entry = viewRef.current && getThread(viewRef.current.state, id)?.comments[index];
    if (entry) onSaidRef.current?.({ thread: id, at: entry.at, body: entry.body, was });
  }, []);

  const onCommitEdit = useCallback((id: string, index: number, body: string) => {
    setEditing(null);
    const view = viewRef.current;
    if (!view) return;
    const entry = getThread(view.state, id)?.comments[index];
    if (!entry) {
      const o = orphanOf(id);
      const oEntry = o?.comments[index];
      if (o && oEntry && body.trim() !== "" && body !== oEntry.body) {
        orphansRef.current?.onUpdateBody(id, index, body);
      }
      return;
    }
    if (body.trim() === "") {
      if (index === 0 && entry.body === "") {
        // An abandoned draft (opened, never written) is discarded on blur.
        deleteThread(view, id);
        setActiveThread(view, null);
        setActiveId((a) => (a === id ? null : a));
      }
      // Emptying an existing entry reverts it; deleting is an explicit act.
    } else if (body !== entry.body) {
      updateCommentBody(view, id, index, body);
      said(id, index, entry.body);
    }
  }, [orphanOf, said]);

  const onCancelEdit = useCallback((id: string, index: number) => {
    setEditing(null);
    const view = viewRef.current;
    if (!view || index !== 0) return;
    if (getThread(view.state, id)?.comments[0]?.body === "") {
      deleteThread(view, id);
      setActiveThread(view, null);
      setActiveId((a) => (a === id ? null : a));
    }
  }, []);

  const onReply = useCallback((id: string, body: string) => {
    const view = viewRef.current;
    if (!view) return;
    if (!getThread(view.state, id) && orphanOf(id)) {
      orphansRef.current?.onReply(id, authorRef.current, body);
      return;
    }
    const before = getThread(view.state, id)?.comments.length ?? 0;
    addReply(view, id, authorRef.current, body);
    said(id, before, "");
  }, [orphanOf, said]);

  const onDeleteThread = useCallback((id: string) => {
    const view = viewRef.current;
    if (!view) return;
    setEditing((e) => (e?.id === id ? null : e));
    setActiveId((a) => (a === id ? null : a));
    if (!getThread(view.state, id) && orphanOf(id)) {
      orphansRef.current?.onDeleteThread(id);
      return;
    }
    deleteThread(view, id);
    setActiveThread(view, null);
  }, [orphanOf]);

  const onDeleteReply = useCallback((id: string, index: number) => {
    const view = viewRef.current;
    if (!view) return;
    setEditing((e) => (e && e.id === id && e.index === index ? null : e));
    if (!getThread(view.state, id) && orphanOf(id)) {
      orphansRef.current?.onDeleteReply(id, index);
      return;
    }
    deleteReply(view, id, index);
  }, [orphanOf]);

  // Orphans arrive/leave outside editor transactions — re-derive the rail.
  useEffect(() => {
    recompute();
  }, [orphans, recompute]);

  useImperativeHandle(
    ref,
    () => ({
      setSearch(query, caseSensitive) {
        const view = viewRef.current;
        if (!view) {
          pendingRef.current = { query, caseSensitive };
          return;
        }
        dispatchMeta(view, { kind: "set", query, caseSensitive });
        report();
        scrollToCurrent(view);
      },
      searchNext() {
        const view = viewRef.current;
        if (!view) return;
        dispatchMeta(view, { kind: "next" });
        report();
        scrollToCurrent(view);
      },
      searchPrev() {
        const view = viewRef.current;
        if (!view) return;
        dispatchMeta(view, { kind: "prev" });
        report();
        scrollToCurrent(view);
      },
      focusStart() {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch(view.state.tr.setSelection(Selection.atStart(view.state.doc)).scrollIntoView());
        view.focus();
      },
      clearSearch() {
        pendingRef.current = null;
        const view = viewRef.current;
        if (!view) return;
        dispatchMeta(view, { kind: "clear" });
        report();
      },
      commentSelection() {
        const view = viewRef.current;
        if (!view) return false;
        // In a sheet the comment is the selected cell's, a caret in it too.
        if (!showsSheet(view.state) && !selectionInState(view)) return false;
        createCommentRef.current(view);
        return true;
      },
      copyAsMarkdown() {
        const view = viewRef.current;
        const crepe = crepeRef.current;
        if (!view || !crepe) return;
        selectionInState(view);
        void copyAsMarkdown(crepe.editor.ctx, view).then((went) => {
          const notice = copyAsMarkdownNotice(went);
          if (notice) onNoticeRef.current?.(notice);
        });
      },
      refreshThreadBodies(bodies: Map<string, CommentEntry[]>) {
        const view = viewRef.current;
        if (!view) return;
        refreshThreadBodies(view, bodies);
      },
      flushMarkdown() {
        const crepe = crepeRef.current;
        if (!crepe || !viewRef.current) return;
        tell(crepe);
      },
      returnToTable() {
        const view = viewRef.current;
        if (view) returnToTable(view);
      },
      revealSelection() {
        const view = viewRef.current;
        if (view && !revealCell(view)) view.dispatch(view.state.tr.scrollIntoView());
      },
      focus() {
        const view = viewRef.current;
        if (view) focusSheet(view);
      },
      fitSheetColumns() {
        const view = viewRef.current;
        if (!view) return;
        fitSheetColumns(view);
        view.focus();
      },
      sheetTool(name) {
        const view = viewRef.current;
        if (!view || !showsSheet(view.state)) return;
        // A comment's card takes the keys; after any other tool the next
        // key is the sheet's.
        if (name === COMMENT_TOOL) return createCommentRef.current(view);
        // Going to a comment is asking to see it: hidden ones are shown.
        if (name === NEXT_COMMENT_TOOL) onRequestShowCommentsRef.current?.();
        sheetTool(name)(view.state, view.dispatch, view);
        focusSheet(view);
      },
      document() {
        return viewRef.current?.state.doc.toJSON() ?? null;
      },
      follow(document) {
        const view = viewRef.current;
        if (!view || document == null) return false;
        const now = view.state.doc;
        let next: typeof now;
        try {
          next = view.state.schema.nodeFromJSON(document);
        } catch {
          return false;
        }
        const start = now.content.findDiffStart(next.content);
        if (start === null) return true;
        // The same stretch from the end, kept from running back over the
        // start where the same words repeat on both sides of the change.
        let { a: endNow, b: endNext } = now.content.findDiffEnd(next.content) ?? { a: start, b: start };
        const over = start - Math.min(endNow, endNext);
        if (over > 0) {
          endNow += over;
          endNext += over;
        }
        view.dispatch(view.state.tr.replace(start, endNow, next.slice(start, endNext)).setMeta("addToHistory", false));
        return true;
      },
      readsAs(disk, mine) {
        const crepe = crepeRef.current;
        if (!crepe || !viewRef.current) return false;
        return readsAs(crepe.editor.ctx, disk, mine);
      },
    }),
    [],
  );

  return (
    <>
      <Milkdown />
      {/* A sheet is one table: it has no outline. */}
      {!sheetShown && <DocOutline getView={getView} tick={outlineTick} />}
      {tableMenu && (
        <TableMenu
          {...tableMenu}
          paste={paste}
          onPasteRefused={() => onNotice?.(`Paste isn't available from a menu here. Press ${keys("⌘V")} to paste.`)}
          onClose={() => {
            setTableMenu(null);
            tableMenuClosed(tableMenu.view);
          }}
        />
      )}
      {filePick && (
        <DriveEmbedPicker
          view={filePick.view}
          at={filePick.at}
          onClose={() => setFilePick(null)}
          onNotice={(text) => onNotice?.(text)}
        />
      )}
      {pick && (
        <CalloutPicker
          anchor={pick.anchor}
          kind={pick.kind}
          onPick={(kind) => {
            const view = viewRef.current;
            setPick(null);
            if (!view) return;
            setCalloutKind(view, pick.pos, kind);
            view.focus();
          }}
          onRemove={() => {
            const view = viewRef.current;
            setPick(null);
            if (view) removeCallout(view, pick.pos);
          }}
          onClose={() => {
            pickClosed.current = { anchor: pick.anchor, at: Date.now() };
            setPick(null);
            viewRef.current?.focus();
          }}
        />
      )}
      {/* The note's rail of comments; in a sheet, the cards of the selected
          cell, beside it. */}
      {commentsVisible && (!sheetShown || beside) && (
        <CommentsRail
          threads={threads}
          activeId={activeId}
          editing={editing}
          beside={sheetShown ? (beside ?? undefined) : undefined}
          over={!sheetShown && cardsOver ? over : undefined}
          selfAuthor={commentAuthor}
          people={railPeople}
          links={railLinksOpen}
          agents={railAgents}
          onActivate={onActivate}
          onStartEdit={onStartEdit}
          onCommitEdit={onCommitEdit}
          onCancelEdit={onCancelEdit}
          onReply={onReply}
          onDeleteThread={onDeleteThread}
          onDeleteReply={onDeleteReply}
        />
      )}
    </>
  );
});

const Editor = forwardRef<EditorHandle, Props>(function Editor(props, ref) {
  return (
    <MilkdownProvider>
      <MilkdownInner {...props} ref={ref} />
    </MilkdownProvider>
  );
});

export default Editor;
