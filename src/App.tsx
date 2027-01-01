import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  NOTIFIED_EACH,
  addsQuestion,
  agentPath,
  cloudForWorkspace,
  cloudNeedsAttention,
  cloudOpening,
  documentStem,
  fromLibraryLayout,
  isShare,
  notificationNotHere,
  sectionIdOf,
  spaceLeftText,
  LAYOUT_NOW,
  leaseFor,
  deletedLibraries,
  libraryDirOf,
  libraryNeedsWorker,
  libraryOf,
  livePathsOf,
  mayMakeLibrary,
  mayOn,
  MY_FILES_DIR,
  audienceOf,
  placeOf,
  relPathIn,
  SHARED_DIR,
  shareAt,
  signsAs,
  toLibraryLayout,
  widerAudience,
  newNotifications,
  type CloudNotification,
  type CloudPendingAddsEvent,
  type CloudPendingDeletesEvent,
  type CloudRemovedEvent,
  type CloudSpace,
  type CloudSpaceLeftEvent,
  type CloudSpaceMovedEvent,
  type CloudUnowned,
  type CloudPage,
  type CloudStatus,
  type PublicPage,
} from "./cloud";
import { integrationPage, type IntegrationAt } from "./CloudIntegrations";
import CloudPanel from "./CloudPanel";
import type { AgentAt } from "./CloudAgents";
import InfoDialog from "./InfoDialog";
import ShareChip from "./ShareChip";
import ShareDialog, { type ShareTarget } from "./ShareDialog";
import LibraryDialog, { type LibraryTarget } from "./LibraryDialog";
import { LeaseBanner } from "./LeaseBanner";
import { LinkedFrom } from "./LinkedFrom";
import type { DeletedFile, FileVersion, RestoreReport, VersionAt, VersionsStatus } from "./versions";
import { restoredWords, type Maker } from "./historyWords";
import CloudSetup, { type CloudSetupMode } from "./CloudSetup";
import { AGENT_INSTRUCTIONS } from "./cloudPrompts";
import Toasts, { type Toast, type ToastAction, type ToastTone } from "./Toasts";
import Drive from "./DriveView";
import type { DriveFound, DriveUse } from "./drive";
import { driveTargetOf, type DriveTarget } from "./driveLink";
import { driveLinks, type DriveShowHow } from "./driveLinks";
import { driveStore, type NewFileTag } from "./driveStore";
import LiveChip from "./LiveChip";
import SyncStatus from "./SyncStatus";
import { Facepile } from "./Avatar";
import EditedChip from "./EditedChip";
import HistoryRail, { versionKey } from "./HistoryRail";
import VersionPreview, { type ShownVersion } from "./VersionPreview";
import WorkspaceHistory from "./WorkspaceHistory";
import VersionsSettings from "./VersionsSettings";
import RecentlyDeleted, { deletedDocuments, lastSeen, type DeletedIn } from "./RecentlyDeleted";
import { dragWindowFromGap } from "./windowDrag";
import { keys, type AppShortcut } from "./keys";
import Editor, { type EditorHandle } from "./Editor";
import DocTitle, { type DocTitleHandle } from "./DocTitle";
import { noteHeadSlots } from "./noteHead";
import NoteViewSwitch from "./NoteViewSwitch";
import { choosePlain, readShownPlain } from "./viewChoice";
import * as viewWords from "./viewWords";
import { titleProblem } from "./titleText";
import type { SearchInfo } from "./searchPlugin";
import Sidebar, {
  forgetTreeView,
  moveTreeViewFromLibrary,
  moveTreeViewIntoLibrary,
  moveTreeViewPath,
  pruneNestedSelection,
  type SidebarMode,
  type SidebarSelection,
} from "./Sidebar";
import TabBar, { type SheetTab } from "./TabBar";
import SheetBar, { SheetGone } from "./SheetBar";
import {
  mirrorKey,
  readStoredSheetWrap,
  setSheetSummary,
  setSheetTools,
  sheetScrollKey,
  sheetShownAt,
  tabOfKey,
  withFacts,
  withShown,
  writeStoredSheetWrap,
  type Sheet,
  type SheetsShown,
} from "./sheets";
import { sheetLabel } from "./sheetWords";
import { START, placeIn, release, showPlace, type PanePlace } from "./panePlace";
import type { SheetReport, SheetTable } from "./tableSheet";
import type { ContextMenuItem } from "./ContextMenu";
import {
  docName,
  isUnsaved,
  isUnsupportedTab,
  holdsNoDocument,
  isUntitled,
  noteHasText,
  remapSteps,
  stepOnto,
  tabLabel,
  toStoredTab,
  type DocTab,
  type Step,
  type Steps,
  type StoredTab,
  type Tab,
  type TabKind,
  type UntitledTab,
} from "./tabs";
import FindBar from "./FindBar";
import WorkspaceSearch from "./WorkspaceSearch";
import Notifications from "./Notifications";
import FigureZoom from "./FigureZoom";
import {
  THEMES,
  THEME_STORAGE_KEY,
  applyTheme,
  darkSchemeQuery,
  readStoredTheme,
  type ResolvedTheme,
  type Theme,
} from "./theme";
import { useUpdateCheck, RELEASES_PAGE, type UpdateController } from "./updater";
import UpdateRequired from "./UpdateRequired";
import HtmlView, { type HtmlViewHandle } from "./HtmlView";
import { mergeHtmlThreads, type HtmlThread } from "./htmlComments";
import { integrationBy } from "./integrations";
import { sanitizeAuthor, sanitizeBody } from "./criticMarkup";
import {
  MD_EXT_RE,
  HTML_EXT_RE,
  isHtmlPath,
  htmlSiblingOf,
  mdSiblingOf,
  stemOf,
  isDocumentPart,
  parseEntityMeta,
  serializeEntityMeta,
  metaIsEmpty,
  emptyMeta,
  expandMarkdown,
  extractMarkdown,
  markerIds,
  type EntityMeta,
  type MdThread,
  type ForeignRecord,
  type LinkRecord,
  type PersonRecord,
  type TableCols,
} from "./metaFile";
import { tableWidthsKey } from "./tableWidths";
import {
  indexDocuments,
  linkTargetPath,
  linksForSidecar,
  pickNotice,
  splitLinkRecords,
  wordsRecord,
  type DocumentIndex,
  type ShareNamed,
  type WorkspaceDocument,
} from "./docLinks";
import { agentsIn, agentsOf, callable, reachOf, taggable } from "./docAgents";
import { botsOf, cannotOpenNotice, canOpen, foldName, peopleForSidecar, peopleOf, sameNameNotice, samePeople, type Person } from "./docPeople";
import type { RailAgents, RailLinks, RailPeople } from "./CommentsRail";
import { useAgentTags } from "./useAgentTags";
import type { LinkContext } from "./linkMark";
import { useDismiss } from "./dismiss";
import { splitFrontmatter } from "./frontmatter";
import { TAGS_MAX, isAutoTag, keyedLines, personTagMentions, writeTag, type DocFacts, type TagDef, type TagFilter } from "./tags";
import { TagsRow, type RowPeople } from "./TagsRow";
import { EditTagDialog, NewTagDialog, ShowAsBoardDialog, type TagEdit } from "./TagDialogs";
import TagsSettings from "./TagsSettings";
import Board from "./Board";
import { fillFirst, unvaluedIn } from "./boardCards";
import { newBoard, parseBoards, regroup, renameCard, serializeBoards } from "./boards";
import {
  backend,
  SaveConflict,
  type BroughtIn,
  type DocumentChange,
  type DocumentPart,
  type DocumentText,
  type FileClipboardPayload,
  type LeftBehind,
  type OpenedDocument,
  type Removed,
  type Restored,
  type Rev,
  type WindowInit,
} from "./backend";

// The text changed somewhere else while this window had edits of its own:
// `theirs` is what it is at now, and what a save over it would be made over.
type Conflict = { theirs: Rev };

const AUTOSAVE_DEBOUNCE_MS = 600;

// What a window opens with where the platform keeps no windows of its own:
// the one window there is, with nothing handed to it.
const ONLY_WINDOW: WindowInit = {
  isMain: true,
  folder: null,
  file: null,
  tabs: [],
  activeId: null,
  restored: false,
};

// Whether this window owns the shared tab session (doklin:session). The backend is
// the authority (take_window_init keys off the real window label); we default to
// true and flip it false for spawned windows once init resolves, so a spawned
// window never clobbers the main window's session. Shared prefs (the theme)
// stay shared across all windows.
let isMainWindow = true;

// The main window's workspace root, mirrored module-level (like isMainWindow)
// so writeStoredSession can include it without threading it through every call
// site. Deliberately kept even while the folder is unreadable (unmounted
// drive), so the workspace self-heals on a later launch like ghost tabs do.
let sessionWorkspaceRoot: string | null = null;

// The current split (descriptor only), mirrored module-level for the same
// reason: every writeStoredSession call site persists it without threading.
let sessionSplit: StoredSplit | null = null;

const basename = (p: string) => p.split(/[\\/]/).pop() || p;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dirname = (p: string) => {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
};

// A markdown file and the html file beside it are ONE document (see
// metaFile.ts): the pair opens as one tab keyed on the markdown path, with an
// in-editor MD/HTML view toggle.

// What a document's parts are called when one could not follow it.
const PART_LABEL: Record<DocumentPart, string> = { rendition: "HTML version", meta: "comments", view: "custom view" };

// A sidecar's text as the records it holds; null (the document has none yet)
// is no records.
const NO_RECENT: string[] = [];
const NO_PEOPLE: Person[] = [];
const NO_STEPS: Steps = { back: [], forward: [] };

// Two lists of records as one, a record's id once: `next`'s where both
// have one. Link records, by their destination; person records, by their
// name.
const unionRecords = <T extends { id: string }>(prev: T[], next: T[]): T[] => {
  const have = new Set(next.map((r) => r.id));
  return [...next, ...prev.filter((r) => !have.has(r.id))];
};

// What every comment of some threads says: where a document's comments
// mention people (`peopleForSidecar`, src/docPeople.ts) and link documents
// (`linksForSidecar`, src/docLinks.ts).
const bodiesOf = (...threads: { comments: { body: string }[] }[][]): string[] =>
  threads.flatMap((list) => list.flatMap((t) => t.comments.map((c) => c.body)));

// The same records, whatever their order: of links, by their destination
// and file.
const sameLinks = (a: LinkRecord[], b: LinkRecord[]): boolean => {
  if (a.length !== b.length) return false;
  const have = new Map(a.map((r) => [r.id, r.file]));
  return b.every((r) => have.get(r.id) === r.file);
};

// Where the workspace's documents are, for the writers that compose a
// sidecar outside a render: its folder, its sections and its documents.
type LinkPlaces = { root: string | null; sections: Pick<CloudStatus, "spaces"> | null; docs: DocumentIndex | null };

// The same people, in the same order, under the same names.
const samePersons = (a: Person[], b: Person[]): boolean =>
  a.length === b.length && a.every((p, i) => p.id === b[i].id && p.name === b[i].name && p.gone === b[i].gone);

// The same documents, in the same places, under the same ids.
const sameDocuments = (a: WorkspaceDocument[], b: WorkspaceDocument[]): boolean =>
  a.length === b.length &&
  a.every((d, i) => d.path === b[i].path && d.fileId === b[i].fileId && d.section === b[i].section);

const metaOf = (text: string | null): { meta: EntityMeta; metaExists: boolean } =>
  text === null
    ? { meta: emptyMeta(), metaExists: false }
    : { meta: parseEntityMeta(text), metaExists: true };

// Three-way merge for markdown thread bodies (externally-changed meta vs the
// open editor's marks): reuses the html merge — which carries the deletion-
// sticks and entry-dedup semantics — under a placeholder anchor.
const MD_MERGE_ANCHOR = { path: "", tag: "", text: "" };
const mergeMdThreads = (
  base: MdThread[],
  mine: MdThread[],
  theirs: MdThread[],
): MdThread[] =>
  mergeHtmlThreads(
    base.map((t) => ({ id: t.id, anchor: MD_MERGE_ANCHOR, comments: t.comments })),
    mine.map((t) => ({ id: t.id, anchor: MD_MERGE_ANCHOR, comments: t.comments })),
    theirs.map((t) => ({ id: t.id, anchor: MD_MERGE_ANCHOR, comments: t.comments })),
  ).map(({ id, comments }) => ({ id, comments }));

// Pick a collision-free paste target inside `destDir`: "name.md", then
// "name copy.md", then "name copy 2.md" (VS Code's convention). Document
// files also keep their sibling stem free — pasting "notes.md" where only
// "notes.html" exists would otherwise fold two unrelated documents into one
// paired tree row.
const uniquePastePath = async (
  destDir: string,
  name: string,
  kind: "file" | "dir",
): Promise<string> => {
  const dot = kind === "file" ? name.lastIndexOf(".") : -1;
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  const isDoc = kind === "file" && (MD_EXT_RE.test(name) || HTML_EXT_RE.test(name));
  const taken = async (p: string): Promise<boolean> => {
    if (await backend.documents.exists(p)) return true;
    if (!isDoc) return false;
    const sibling = HTML_EXT_RE.test(p) ? mdSiblingOf(p) : htmlSiblingOf(p);
    return backend.documents.exists(sibling);
  };
  for (let n = 0; ; n++) {
    const candidate = n === 0 ? name : n === 1 ? `${stem} copy${ext}` : `${stem} copy ${n}${ext}`;
    const full = `${destDir}/${candidate}`;
    if (!(await taken(full))) return full;
  }
};

// The notice after files from another app came in: said only when some
// were left out, or nothing came. A few names, then how many more.
const broughtInNotice = (documents: number, leftOut: string[]): string | null => {
  if (documents > 0 && leftOut.length === 0) return null;
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const shown = [...new Set(leftOut)].slice(0, 3);
  const more = leftOut.length - shown.length;
  const parts = more > 0 ? [...shown, `${more} more`] : shown;
  const names = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  if (documents === 0) {
    return `Nothing added. Doklin opens only Markdown and HTML files${leftOut.length > 0 ? `, so it left out ${names}` : ""}.`;
  }
  return `Added ${count(documents, "document")}. Left out ${count(leftOut.length, "file")} Doklin doesn’t open: ${names}.`;
};

type DocView = "md" | "html";

/* ---------- Split view ----------
   The editor area can split into two side-by-side panes. The app's whole
   document machinery (autosave, watcher, conflicts, comments, find)
   stays bound to ONE document — the FOCUSED pane's — and
   `SplitPane` describes the other pane:

   - Same-document split (`doc === null`): the active document open in both
     panes, each with its own MD/HTML pick (VS Code-style "same file
     twice"). Everything is the active document's own state, so html panes
     stay fully live (comment layer included). When exactly one pane shows
     markdown, THAT pane is the live editor (the machinery normalizes sides
     to keep it focused); when both show markdown, the non-focused pane is a
     read-only MIRROR that refreshes from each autosave — two Milkdown
     instances of one document must never both accept edits.
   - Two-document split (`doc` loaded): the other pane shows a second
     document read-only, kept fresh by the shared file watcher. Interacting
     with it (click, comment) promotes it to the focused document — a pure
     role swap, no editor remount, so caret/scroll/undo survive.

   By construction the focused pane is always the OPPOSITE side of
   `split.side`; there is no separate focus state to drift. */
type PaneSide = "left" | "right";
const otherSide = (s: PaneSide): PaneSide => (s === "left" ? "right" : "left");

// Where a split pane's scroll offset lives. Two-document companions share
// the per-tab key — the doc restores at the same place when it later opens
// focused. A same-document MIRROR pane gets its own key: the live pane's
// offset for that tab must not be clobbered by the mirror's.
const companionScrollKey = (s: SplitPane) => (s.doc ? s.tabId : `mirror:${s.tabId}`);

// The demoted document's full state, stashed so promoting it back is instant
// and lossless. `contents` is the markdown as this pane's editor last knew it
// (used only for remounts — the mounted editor keeps its own state).
type CompanionDoc = {
  path: string;
  kind: TabKind;
  missing: boolean;
  contents: string;
  snapshot: Rev | null;
  htmlPath: string | null;
  hasHtml: boolean;
  htmlContent: string | null;
  threads: HtmlThread[];
  sidecarExists: boolean;
  // The entity meta's markdown-side sections ride the stash too, so a swap
  // never has a window where a meta write could drop them (see metaFile.ts).
  mdThreads: MdThread[];
  mdOrphans: MdThread[];
  tcols: TableCols[];
  metaLinks: LinkRecord[];
  metaPeople: PersonRecord[];
  metaForeign: ForeignRecord[];
  // The pane document's frontmatter block, split off the same way the active
  // document's is: `contents` above is the BODY, so promoting this pane must
  // hand the block back to the writers or the next save would prepend the
  // other document's block.
  head: string;
  conflict: Conflict | null;
  dirty: boolean;
};

type SplitPane = {
  side: PaneSide; // which side this (non-focused) pane renders on
  tabId: string;
  view: DocView;
  doc: CompanionDoc | null; // null = same-document split
};

const SYNC_SCROLL_STORAGE_KEY = "doklin:split-sync-scroll";
const SPLIT_RATIO_STORAGE_KEY = "doklin:split-ratio";

// Sync scroll is opt-in: independent panes (each scrolls on its own, under
// the pointer) are what most people expect from a split.
function readStoredSyncScroll(): boolean {
  try {
    return localStorage.getItem(SYNC_SCROLL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const SIDEBAR_WIDTH_STORAGE_KEY = "doklin:sidebar-width";
const SIDEBAR_MIN_W = 180;
const SIDEBAR_MAX_W = 440;

function readStoredSidebarWidth(): number {
  try {
    const v = parseInt(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY) || "", 10);
    if (Number.isFinite(v)) return Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, v));
  } catch {
    // ignore
  }
  return 240;
}

function readStoredSplitRatio(): number {
  try {
    const v = parseFloat(localStorage.getItem(SPLIT_RATIO_STORAGE_KEY) || "");
    if (Number.isFinite(v)) return Math.min(0.8, Math.max(0.2, v));
  } catch {
    // ignore
  }
  return 0.5;
}

// The file name (no extension) the Save prompt offers for an untitled note:
// its title, with the characters a file name can't hold swapped out.
const suggestedFileName = (title: string) =>
  title.replace(/[/\\:]/g, "-").trim() || "Untitled";

const COMMENTS_VISIBLE_STORAGE_KEY = "doklin:comments-visible";
const SIDEBAR_OPEN_STORAGE_KEY = "doklin:sidebar-open";
const SESSION_STORAGE_KEY = "doklin:session";
// Documents or the Drive, per workspace: the window's own (sessionStorage),
// so two windows on one workspace each keep theirs.
const MAIN_MODE_STORAGE_KEY = "doklin:main-mode";

function readMainMode(root: string | null): SidebarMode {
  if (!root) return "documents";
  try {
    const all = JSON.parse(sessionStorage.getItem(MAIN_MODE_STORAGE_KEY) || "{}") as Record<string, unknown>;
    return all[root] === "drive" ? "drive" : "documents";
  } catch {
    return "documents";
  }
}

function writeMainMode(root: string | null, mode: SidebarMode) {
  if (!root) return;
  try {
    const all = JSON.parse(sessionStorage.getItem(MAIN_MODE_STORAGE_KEY) || "{}") as Record<string, unknown>;
    sessionStorage.setItem(MAIN_MODE_STORAGE_KEY, JSON.stringify({ ...all, [root]: mode }));
  } catch {
    // Not kept: the documents next time.
  }
}
const DOC_ZOOM_STORAGE_KEY = "doklin:doc-zoom";
const FULL_WIDTH_STORAGE_KEY = "doklin:full-width";

/* ---------- Full width (Settings → Appearance) ----------
   The note reads in a 680px column (--doc-measure); full width lifts that
   cap so the note spans its pane, side padding kept — Notion's "Full width",
   Obsidian's readable line length turned off. Per app, like zoom: it's about
   the reader's screen, not the file. Applied as data-full-width on <html>,
   which App.css keys on. */
function readStoredFullWidth(): boolean {
  try {
    return localStorage.getItem(FULL_WIDTH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function applyFullWidth(on: boolean) {
  document.documentElement.toggleAttribute("data-full-width", on);
}

/* ---------- Document zoom (⌘+ / ⌘- / ⌘0) ----------
   One factor scales BOTH versions of a document, so switching MD↔HTML never
   changes the reading size: the markdown editor's typography derives from
   --doc-zoom on <html> (App.css), and the html rendition is zoomed inside its
   sandboxed frame by the comment bridge (htmlBridge.ts). App chrome doesn't
   scale — this is a reading control, not a window zoom.

   The setting is per app, not per document, and persists across launches —
   font size is about the reader's eyes, not about the file. Discrete rungs
   (browser-style) keep every step meaningful and reversible. */
const DOC_ZOOM_STEPS = [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
const DOC_ZOOM_DEFAULT = 1;

function nearestZoomStep(z: number): number {
  return DOC_ZOOM_STEPS.reduce(
    (best, s) => (Math.abs(s - z) < Math.abs(best - z) ? s : best),
    DOC_ZOOM_DEFAULT,
  );
}

// Snapped to a rung on the way in: a stale or hand-edited value would
// otherwise strand ⌘+/⌘- off the ladder.
function readStoredDocZoom(): number {
  try {
    const v = parseFloat(localStorage.getItem(DOC_ZOOM_STORAGE_KEY) || "");
    if (Number.isFinite(v)) return nearestZoomStep(v);
  } catch {
    // ignore
  }
  return DOC_ZOOM_DEFAULT;
}

function stepDocZoom(current: number, dir: 1 | -1): number {
  const i = DOC_ZOOM_STEPS.indexOf(nearestZoomStep(current));
  return DOC_ZOOM_STEPS[Math.min(DOC_ZOOM_STEPS.length - 1, Math.max(0, i + dir))];
}

const uuid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `id-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;

// Where untitled notes' buffers live (src-tauri/src/untitled.rs), asked for
// once before this window builds its first tab. A new note's buffer is named
// after its tab; the file itself appears with the note's first autosave.
let untitledDir = "";
const untitledPathFor = (id: string) => `${untitledDir}/${id}.md`;

// What a tab's document is loaded from. `rev` is null for a note that has
// never been written.
type LoadedDoc = Omit<OpenedDocument, "rev"> & { rev: Rev | null };

// Open a tab's document. An untitled note nothing has been typed into has no
// buffer yet — that is an empty note, not a missing file.
const openTabDoc = async (tab: StoredTab): Promise<LoadedDoc> => {
  try {
    return await backend.documents.open(tab.path);
  } catch (e) {
    if (tab.kind === "untitled") return { text: "", rev: null, meta: null, view: null, rendition: null, note: null };
    throw e;
  }
};

// An untitled note's title, kept by its buffer's path: the buffer holds the
// text alone, and a note with a title and no text yet has no buffer at all.
const UNTITLED_TITLE_PREFIX = "doklin:untitled-title:";
const storedUntitledTitle = (path: string): string => {
  try {
    return localStorage.getItem(UNTITLED_TITLE_PREFIX + path) ?? "";
  } catch {
    return "";
  }
};
const storeUntitledTitle = (path: string, title: string) => {
  try {
    if (title) localStorage.setItem(UNTITLED_TITLE_PREFIX + path, title);
    else localStorage.removeItem(UNTITLED_TITLE_PREFIX + path);
  } catch {
    // ignore
  }
};

// An untitled note is finished with: its buffer, and the title kept for it.
const discardUntitled = async (path: string) => {
  storeUntitledTitle(path, "");
  await backend.untitled?.discard(path);
};

// An untitled note's tab, read back out of its buffer and its kept title —
// or null when it has neither text nor a title: then it is not a note any
// more, and what is left of it is deleted. (A buffer that fails to read is
// left alone; if it does hold a note, the next launch finds it.)
const restoreUntitled = async (id: string, path: string): Promise<UntitledTab | null> => {
  const title = storedUntitledTitle(path);
  let md = "";
  try {
    md = (await backend.documents.read(path)).text;
  } catch {
    if (!title) return null;
  }
  if (!noteHasText(md) && !title) {
    void discardUntitled(path).catch(() => {});
    return null;
  }
  return { id, kind: "untitled", path, title, unsaved: true };
};

// What can be done with an untitled note whose tab is about to close.
type UnsavedChoice = "save" | "discard" | "cancel";

// A yes-or-no put to the user before something that lets more people see a
// document, or takes a folder off other people's Macs.
type Question = { title: string; body: string; confirm: string; answer: (yes: boolean) => void };

// One in-app delete, as undo needs to see it — see deletedStackRef.
type DeletedRecord = {
  undo: () => Promise<Restored>;
  openPaths: string[];
  /** The pages that stopped with it, each with the absolute path of its
   *  document, to publish again at the same addresses. */
  pages: { abs: string; page: PublicPage }[];
};

/** The pages a delete of `target` stops: a page lives as long as its
 *  document, so the document's own (either of its versions), or every one
 *  under a folder. The iPhone says the same (`pagesGoing`, EntryActions.swift
 *  — change both). */
function pagesGoing(cloud: CloudStatus | null, target: string, kind: "file" | "dir"): { abs: string; page: PublicPage }[] {
  if (!cloud) return [];
  const stem = documentStem(target).toLowerCase();
  return cloud.public
    .map((page) => ({ abs: `${cloud.root}/${page.path}`, page }))
    .filter(({ abs }) => (kind === "dir" ? abs.startsWith(`${target}/`) : documentStem(abs).toLowerCase() === stem));
}

/** What a delete says of the pages it stops, as a sentence: before it, when
 *  it is asked first, or after — empty when it stops none. `many`: more than
 *  one thing is deleted. */
function pagesGoingLine(cloud: CloudStatus | null, going: { page: PublicPage }[], after: boolean, many: boolean): string {
  if (!cloud || going.length === 0) return "";
  const at = `${cloud.domain}/${going[0].page.slug}`;
  if (after) {
    return going.length === 1 ? `Its public page at ${at} stopped with it.` : `${going.length} public pages stopped with it.`;
  }
  return going.length === 1
    ? `The public page at ${at} stops working.`
    : `${going.length} public pages in ${many ? "them" : "it"} stop working.`;
}
const THEME_LABEL: Record<Theme, string> = {
  system: "System",
  light: "Light",
  paper: "Paper",
  dark: "Dark",
};

// Paint the stored theme and width before the first render, not after it.
if (typeof document !== "undefined") {
  applyTheme(readStoredTheme());
  applyFullWidth(readStoredFullWidth());
}

function readStoredSidebarOpen(): boolean {
  try {
    const v = localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY);
    if (v === "1") return true;
    if (v === "0") return false;
  } catch {
    // ignore
  }
  return true;
}

function writeStoredSidebarOpen(open: boolean) {
  try {
    localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // ignore
  }
}

// The persisted session is keyed by workspace root so each directory remembers
// its OWN open tabs: opening directory B never shows directory A's tabs, and
// reopening A brings A's tabs back. Tabs opened with no folder (a bare launch)
// live under a sentinel key. `lastRoot` records which workspace to restore on a
// bare launch, where the command line names no folder.
type StoredSplit = { tabId: string; view: DocView; side: PaneSide };
type SessionEntry = { tabs: StoredTab[]; activeId: string | null; split?: StoredSplit | null };
type StoredSessions = { lastRoot: string | null; sessions: Record<string, SessionEntry> };
const NO_WORKSPACE_KEY = "<no-workspace>";
const sessionKeyFor = (root: string | null) => root ?? NO_WORKSPACE_KEY;

function sanitizeSplit(raw: unknown): StoredSplit | null {
  const s = raw as StoredSplit | null | undefined;
  return s &&
    typeof s.tabId === "string" &&
    (s.view === "md" || s.view === "html") &&
    (s.side === "left" || s.side === "right")
    ? { tabId: s.tabId, view: s.view, side: s.side }
    : null;
}

function sanitizeTabs(raw: unknown): StoredTab[] {
  return Array.isArray(raw)
    ? raw
        .filter(
          (t: unknown): t is StoredTab =>
            !!t &&
            typeof (t as StoredTab).id === "string" &&
            typeof (t as StoredTab).path === "string" &&
            ((t as StoredTab).kind === "file" || (t as StoredTab).kind === "untitled"),
        )
        .map(({ id, kind, path }) => ({ id, kind, path }))
    : [];
}

// Read the whole keyed-session map. Anything that is not a version-2 map
// reads as no saved session.
function readAllSessions(): StoredSessions {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return { lastRoot: null, sessions: {} };
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 2 || !parsed?.sessions || typeof parsed.sessions !== "object") {
      return { lastRoot: null, sessions: {} };
    }
    const sessions: Record<string, SessionEntry> = {};
    for (const [key, val] of Object.entries(parsed.sessions as Record<string, unknown>)) {
      const v = val as { tabs?: unknown; activeId?: unknown; split?: unknown };
      sessions[key] = {
        tabs: sanitizeTabs(v?.tabs),
        activeId: typeof v?.activeId === "string" ? v.activeId : null,
        split: sanitizeSplit(v?.split),
      };
    }
    const lastRoot = typeof parsed.lastRoot === "string" ? parsed.lastRoot : null;
    return { lastRoot, sessions };
  } catch {
    return { lastRoot: null, sessions: {} };
  }
}

// The saved tabs/active for one workspace (empty if that directory was never
// opened, or had no tabs when last left).
function readStoredSession(root: string | null): SessionEntry {
  return readAllSessions().sessions[sessionKeyFor(root)] ?? { tabs: [], activeId: null };
}

function writeStoredSession(tabs: Tab[], activeId: string | null) {
  // Only the main window owns the persisted session; spawned windows are driven
  // by take_window_init, so they must not clobber the shared session key.
  if (!isMainWindow) return;
  try {
    const all = readAllSessions();
    const key = sessionKeyFor(sessionWorkspaceRoot);
    // An empty workspace stores no entry (rather than a stub for every directory
    // ever opened); it reads back as "no tabs" either way. `lastRoot` still
    // points here so a later bare launch reopens this folder.
    if (tabs.length === 0) delete all.sessions[key];
    else all.sessions[key] = { tabs: tabs.map(toStoredTab), activeId, split: sessionSplit };
    all.lastRoot = sessionWorkspaceRoot;
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ version: 2, lastRoot: all.lastRoot, sessions: all.sessions }),
    );
  } catch {
    // ignore
  }
}

// The removals this window has already acted on (`root@at`): each is told
// twice — as an event, and in the list a window asks for once it is up — and
// must be shown once.
const shownRemovals = new Set<string>();

// Drop one folder's saved tabs: the folder is gone from this Mac (a workspace
// this Mac lost access to), so there is nothing left to come back to.
function forgetStoredSession(root: string) {
  if (!isMainWindow) return;
  try {
    const all = readAllSessions();
    delete all.sessions[sessionKeyFor(root)];
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        lastRoot: all.lastRoot === root ? null : all.lastRoot,
        sessions: all.sessions,
      }),
    );
  } catch {
    // ignore
  }
}

/* ---------- A folder connected: its files into Library ----------
   Connecting a folder, or resuming one whose files are not in Library yet,
   moves the files at its top into `Library/`, beside `My files/` and
   `Shared with me/` (the engine's move, engine/src/cloud/layout.rs). What is
   stored about paths in that folder follows, by the move's rule
   (`toLibraryLayout`): the tabs kept for every folder (`doklin:session`)
   and how its tree was left (`doklin:sidebar-tree`). */

// Where a path stored from before is, once the folder at `root` has moved.
const intoLibrary = (root: string) => (path: string) => {
  const rel = relPathIn(root, path);
  return rel === null ? path : `${root}/${toLibraryLayout(rel)}`;
};

/** The stored tabs of every folder, each path where `moved` says it is now. */
function moveStoredTabs(moved: (path: string) => string): void {
  try {
    const all = readAllSessions();
    for (const entry of Object.values(all.sessions)) {
      entry.tabs = entry.tabs.map((t) => ({ ...t, path: moved(t.path) }));
    }
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ version: 2, lastRoot: all.lastRoot, sessions: all.sessions }),
    );
  } catch {
    // ignore
  }
}

/** The stored tabs and tree of the folder at `root`, moved where the move
 *  put their paths. */
function moveStoredPathsIntoLibrary(root: string): void {
  moveStoredTabs(intoLibrary(root));
  moveTreeViewIntoLibrary(root);
}

/* ---------- ONE-TIME: from Private and Restricted ----------
   To be deleted with the engine's `from_library`
   (engine/src/cloud/layout.rs). A workspace folder laid out by the build
   before sharing in place has its `Private/` renamed `My files/` and what
   was under `Restricted/` moved under `Shared with me/`, as the app starts
   (or as the folder is resumed). What is stored about paths in it follows,
   by the same rule (`fromLibraryLayout`). */

const fromLibrary = (root: string) => (path: string) => {
  const rel = relPathIn(root, path);
  return rel === null || rel === "" ? path : `${root}/${fromLibraryLayout(rel)}`;
};

function moveStoredPathsFromLibrary(root: string): void {
  moveStoredTabs(fromLibrary(root));
  moveTreeViewFromLibrary(root);
}

export default function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [initialMarkdown, setInitialMarkdown] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  const [ready, setReady] = useState(false);
  const [loadKey, setLoadKey] = useState(0);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  // `path` (open file) and `workspaceRoot` (folder) are independent, not two
  // modes. Opening a file vs a folder must differ ONLY in UI: `workspaceRoot`
  // gates the sidebar and nothing else. The file lifecycle (load/edit/autosave/
  // watch/conflict) keys off `path` alone — keep it that way; never branch file
  // handling on whether a workspace is open.
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  // The sidebar's selected rows (files or folders; ⌘/⇧-click multi-selects).
  // Lives here — not in Sidebar — because the PRIMARY selection (the last
  // entry, the row clicked most recently) is the creation context: saving an
  // untitled note defaults into the selected folder (or next to the selected
  // file), falling back to the sidebar's first list (`libraryDir`).
  // Mirrored in a ref for async readers.
  const [sidebarSelection, setSidebarSelection] = useState<SidebarSelection[]>([]);
  const sidebarSelectionRef = useRef<SidebarSelection[]>([]);
  // The in-app Save As prompt (shown instead of the native save panel when a
  // workspace decides the destination): the folder is fixed, only the name is
  // asked for. null = closed. Whoever opened it is waiting on the answer —
  // `savePromptDoneRef` resolves true once the note is a file, false when the
  // prompt is dismissed.
  const [savePrompt, setSavePrompt] = useState<{ dir: string; suggested: string } | null>(null);
  const savePromptDoneRef = useRef<((saved: boolean) => void) | null>(null);
  // The question an untitled note with text in it raises before its tab
  // closes (see closeTab): which note, and the resolver for the answer.
  const [unsavedPrompt, setUnsavedPrompt] = useState<{ title: string } | null>(null);
  // The document whose title takes the caret once it shows: a new document,
  // a new note.
  const [titleFocus, setTitleFocus] = useState<string | null>(null);
  // The title above the focused pane's note.
  const docTitleRef = useRef<DocTitleHandle>(null);
  // Where each pane's note shows its title and tags: inside its editor,
  // first in the note (src/noteHead.ts). Kept for as long as the pane is,
  // so a title being typed keeps its words when the editor is made again.
  const [headSlots] = useState(() => ({ left: noteHeadSlots(), right: noteHeadSlots() }));
  // The custom views of the notes open in a pane, by path, as each was read
  // with its note and again when it changed (docs/views.md); a note with
  // none is not here. Which of them this device shows plain is its own
  // choice, kept on it (viewChoice.ts).
  const [viewTexts, setViewTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const rememberView = useCallback((path: string, text: string | null) => {
    setViewTexts((had) => {
      if ((had.get(path) ?? null) === text) return had;
      const next = new Map(had);
      if (text === null) next.delete(path);
      else next.set(path, text);
      return next;
    });
  }, []);
  const [shownPlain, setShownPlain] = useState(readShownPlain);
  const showPlain = useCallback((path: string, plain: boolean) => setShownPlain((had) => choosePlain(had, path, plain)), []);
  const unsavedAnswerRef = useRef<((choice: UnsavedChoice) => void) | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => readStoredSidebarOpen());
  // The comment layer: visible by default, hideable app-wide (persisted) so a
  // marked-up document can be read clean. The count comes from the editor and
  // drives the tab-bar toggle (which only shows when there's something to hide).
  const [commentsVisible, setCommentsVisible] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COMMENTS_VISIBLE_STORAGE_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [commentCount, setCommentCount] = useState(0);
  const showComments = useCallback(() => setCommentsVisible(true), []);
  const toggleComments = useCallback(() => setCommentsVisible((v) => !v), []);
  const [treeRefreshToken, setTreeRefreshToken] = useState(0);
  // A new one remounts the sidebar, which then reads how its tree was left
  // afresh: after the stored paths have moved under it (moveIntoLibrary).
  const [treeViewEpoch, setTreeViewEpoch] = useState(0);
  // Undo stack for trashed entries. `files` is everything one delete moved to
  // the Trash (a markdown file's html rendition rides along); `openPaths` are
  // the file tabs the delete closed (the entry itself for a file, everything
  // under it for a folder) so ⌘Z can reopen them after restoring.
  const deletedStackRef = useRef<DeletedRecord[]>([]);
  const currentMarkdownRef = useRef<string>("");
  const lastSavedRef = useRef<string>("");
  const baselineCapturedRef = useRef<boolean>(false);
  const pathRef = useRef<string | null>(null);
  const snapshotRef = useRef<Rev | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const conflictRef = useRef<Conflict | null>(null);
  // Imperative mirrors of the tab list + active id, so async operations read the
  // latest value without stale closures (same pattern as pathRef/dirtyRef).
  const tabsRef = useRef<Tab[]>([]);
  const activeIdRef = useRef<string | null>(null);
  // The place each tab's pane is at (panePlace.ts), taken before the editor
  // remounts on a switch and put back once the incoming editor is ready.
  // DOM-level (.editor-wrap), so it needs no editor internals. In-memory only:
  // a fresh launch starts at the top.
  const scrollPositionsRef = useRef<Map<string, PanePlace>>(new Map());

  /* ---------- Sheets state ----------
     A note's tables open as sheets (sheets.ts), each a tab of its own in
     the strip, and which of them every editor on screen shows in its
     note's place. The document machinery knows nothing of them: the active
     tab stays the note's. None of it is stored. */
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const sheetsRef = useRef<Sheet[]>([]);
  const [sheetShown, setSheetShown] = useState<SheetsShown>({});
  const sheetShownRef = useRef<SheetsShown>({});
  const [sheetWrap, setSheetWrap] = useState<boolean>(() => readStoredSheetWrap());
  // The place each sheet is at, by sheetScrollKey: beside the notes' own
  // above.
  const sheetScrollsRef = useRef<Map<string, PanePlace>>(new Map());
  const adoptSheets = useCallback((next: Sheet[]) => {
    sheetsRef.current = next;
    setSheets(next);
  }, []);
  const adoptSheetShown = useCallback((next: SheetsShown) => {
    if (next === sheetShownRef.current) return;
    sheetShownRef.current = next;
    setSheetShown(next);
  }, []);
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());
  const [fullWidth, setFullWidth] = useState<boolean>(() => readStoredFullWidth());
  const [docZoom, setDocZoom] = useState<number>(() => readStoredDocZoom());

  // md/html rendition state for the ACTIVE document. `hasHtml` = an html
  // rendition exists on disk; `docView` = which version the editor area shows;
  // `htmlContent` = the rendition's markup (fed to a sandboxed iframe).
  // htmlPathRef mirrors the rendition path for async readers (watcher events,
  // debounced writes). The markdown editor stays mounted (hidden) in html view so
  // toggling back keeps cursor, undo history, and unsaved state.
  const [docView, setDocViewState] = useState<DocView>("md");
  const docViewRef = useRef<DocView>("md");
  const [hasHtml, setHasHtml] = useState(false);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  // Mirror for stash-time readers (the split view's focus swap packs the
  // whole active-doc state into a CompanionDoc synchronously).
  const htmlContentRef = useRef<string | null>(null);
  const htmlPathRef = useRef<string | null>(null);
  // Comment threads on the ACTIVE document's html rendition, mirrored from
  // the entity META file (see metaFile.ts). The ref
  // mirrors state for async readers (watcher events, debounced writes) —
  // same pattern as pathRef. `htmlSidecarExistsRef` remembers whether the
  // meta file is on disk: an empty thread list never CREATES a file.
  const [htmlThreads, setHtmlThreads] = useState<HtmlThread[]>([]);
  const htmlThreadsRef = useRef<HtmlThread[]>([]);
  const htmlSidecarExistsRef = useRef(false);
  const sidecarWriteTimerRef = useRef<number | null>(null);
  // The rest of the ACTIVE entity's meta file: markdown thread bodies (live =
  // rooted by a marker in the doc; orphans = marker gone, kept + railed),
  // plus records a newer app version owns (carried through rewrites). The
  // markdown on DISK is the hybrid form — markers only; expandMarkdown /
  // extractMarkdown convert at every read/write, so the editor (whose
  // comment layer parses CriticMarkup) always sees the full form.
  const mdThreadsRef = useRef<MdThread[]>([]);
  const [mdOrphans, setMdOrphans] = useState<MdThread[]>([]);
  const mdOrphansRef = useRef<MdThread[]>([]);
  // The active document's persisted table column widths. State because the
  // editor takes them as a mount-time prop (they're applied to the parsed
  // doc before the first paint); ref for the async writers, as everywhere
  // else here. See tableWidths.ts for how a record finds its table.
  const [tableWidths, setTableWidths] = useState<TableCols[]>([]);
  const tableWidthsRef = useRef<TableCols[]>([]);
  // The active document's link records as its sidecar holds them for the
  // text on disk: what a meta-only write (the rail's) writes, so it never
  // drops a record that text uses. A save replaces them with the editor's
  // (src/linkMark.ts). State for the editor's mount-time prop, as the
  // widths are.
  const metaLinksRef = useRef<LinkRecord[]>([]);
  const [linkRecords, setLinkRecords] = useState<LinkRecord[]>([]);
  // The same of its person records (src/docPeople.ts), with whoever was
  // picked in a comment's box since: whom each mention in the document
  // means. A save writes the ones its text and its comments use.
  const metaPeopleRef = useRef<PersonRecord[]>([]);
  // What a comment posted on the active document says (`onSaid`, below), for
  // the threads the editor does not hold.
  const onSaidRef = useRef<(said: { thread: string; at: number; body: string; was: string }) => void>(() => {});
  const [personRecords, setPersonRecords] = useState<PersonRecord[]>([]);
  // The workspace's people, for the writers that compose a sidecar outside
  // a render (set where they are read, below).
  const peopleRef = useRef<Person[]>([]);
  // And where its documents are, for the links its comments write.
  const linkPlacesRef = useRef<LinkPlaces>({ root: null, sections: null, docs: null });
  // The link records the sidecar of the document at `path` is to hold: the
  // ones its text uses (`note`; null for a write that is not of the text)
  // and the ones its comments use (`linksForSidecar`, src/docLinks.ts). A
  // document in no workspace links nothing from a comment: its records are
  // its text's.
  const sidecarLinks = useCallback((note: LinkRecord[] | null, bodies: string[], records: LinkRecord[], path: string | null): LinkRecord[] => {
    const { root, sections, docs } = linkPlacesRef.current;
    const rel = path && root ? relPathIn(root, path) : null;
    if (rel === null) return note ?? records;
    return linksForSidecar(note, bodies, records, { path: rel, section: sectionIdOf(sections, rel) }, docs);
  }, []);
  const metaForeignRef = useRef<ForeignRecord[]>([]);
  // The hybrid markdown as last read from / written to disk — lets a
  // body-only comment edit skip the (byte-identical) markdown write. This is
  // the BODY: a leading frontmatter block never reaches it (see below).
  const lastDiskMdRef = useRef<string>("");
  /* ---------- The frontmatter boundary ----------
     Milkdown never sees frontmatter (src/frontmatter.ts). Like
     expandMarkdown / extractMarkdown for comment bodies, the split happens
     at the IO boundary: a load splits the block off the top and hands the
     editor the body; a save prepends the block back, byte for byte, so an
     edit to the prose can't rewrite an agent's `tags:` line, and a change to
     the block alone (an agent, another device) leaves the body untouched.

     `frontmatterRef` is the block the next write re-attaches: the one last
     seen on disk, or the one a tag change (src/tags.ts) has just made,
     until it is down. `diskHeadRef` is the one on disk, so a write whose
     only change is the block still goes out. `frontmatter` is the block the
     note shows its tags from. */
  const frontmatterRef = useRef<string>("");
  const diskHeadRef = useRef<string>("");
  const [frontmatter, setFrontmatter] = useState<string>("");
  // Adopt a document's frontmatter block: the ref the writers read and the
  // state the note shows, in one place so the two can't drift.
  const adoptFrontmatter = useCallback((fullText: string) => {
    const fm = splitFrontmatter(fullText);
    frontmatterRef.current = fm.head;
    diskHeadRef.current = fm.head;
    setFrontmatter(fm.head);
    return fm;
  }, []);
  // Remembered view per document path (session-scoped): a tab you left on HTML
  // comes back on HTML; an html file opened explicitly starts on HTML.
  const viewPrefsRef = useRef<Map<string, DocView>>(new Map());

  const applyDocView = useCallback((v: DocView) => {
    docViewRef.current = v;
    setDocViewState(v);
  }, []);

  /* ---------- Split view state ---------- */

  // The non-focused pane (see the SplitPane comment above). All mutations go
  // through setSplitState so the ref, the session mirror, and persistence
  // stay in lockstep.
  const [split, setSplit] = useState<SplitPane | null>(null);
  const splitRef = useRef<SplitPane | null>(null);
  const [syncScroll, setSyncScroll] = useState<boolean>(() => readStoredSyncScroll());
  const syncScrollRef = useRef(syncScroll);
  syncScrollRef.current = syncScroll;
  const [splitRatio, setSplitRatio] = useState<number>(() => readStoredSplitRatio());
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readStoredSidebarWidth());
  // The same-document split's read-only markdown MIRROR (both panes on md):
  // a second editor of the note that follows the live one at every autosave
  // commit (`followMirror`), and is made again (`mirror:tabId:seq`) from a
  // content snapshot where the live editor itself is: a reload, a view flip.
  const [mirror, setMirror] = useState<{ content: string; seq: number }>({
    content: "",
    seq: 0,
  });
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror;
  // The companion pane's markdown editor handle + its serialized-content
  // tracking: `md` is the editor's latest serialization, `baseline` the
  // serialization matching what's saved on disk, `baselined` whether the
  // mount-time serialization arrived yet. An edit landing in the companion
  // (its comment rail works read-only) promotes the pane — see
  // onCompanionMarkdownChange.
  const companionEditorRef = useRef<EditorHandle>(null);
  // The same-document mirror's editor: asked only about the sheet it shows.
  const mirrorEditorRef = useRef<EditorHandle>(null);
  const companionMdRef = useRef<{ md: string; baseline: string; baselined: boolean }>({
    md: "",
    baseline: "",
    baselined: false,
  });
  // Per-document editor remount counter. An editor instance is keyed by
  // `tabId:seq` — stable across focus swaps (no remount), bumped whenever
  // that document's content is (re)loaded from disk.
  const editorSeqRef = useRef<Map<string, number>>(new Map());
  const bumpEditorSeq = useCallback((tabId: string) => {
    const m = editorSeqRef.current;
    m.set(tabId, (m.get(tabId) ?? 0) + 1);
  }, []);
  // Which tab the document machinery's refs (path, baseline, snapshot…)
  // describe right now: set when a load has installed them and bumped the
  // tab's editor seq, or when a focus swap hands the machinery to an editor
  // that is already mounted; null while a load is in flight or nothing is
  // open. With the seq it names the ONE editor instance whose changes are
  // the active document's — see onMarkdownChange.
  const loadedIdRef = useRef<string | null>(null);
  // Loads are asynchronous and can overlap — close a tab, then ⌘N before its
  // neighbour has finished loading — while the machinery is ONE set of refs.
  // Only the latest may install into it: whatever is about to (a load, the
  // reset to no document, a focus swap) takes a ticket, and a load that
  // wakes from an await to find a newer one stops where it is.
  const loadTicketRef = useRef(0);
  // The two panes' scroll containers and (when a pane shows html) their
  // HtmlView handles, by side — the scroll-sync plumbing.
  const wrapElsRef = useRef<Record<PaneSide, HTMLElement | null>>({
    left: null,
    right: null,
  });
  const htmlHandlesRef = useRef<Record<PaneSide, HtmlViewHandle | null>>({
    left: null,
    right: null,
  });
  // Where an html pane docks its own controls (Comment):
  // the tab bar when a single pane is open, that pane's header when split —
  // the same rule the MD/HTML switcher follows. HtmlView portals its button
  // row into the node, so these are STATE, not refs: the portal has to
  // re-render once the node exists. Until then HtmlView renders no row at
  // all rather than flashing one over the document (see controlsSlot).
  const [barToolSlot, setBarToolSlot] = useState<HTMLDivElement | null>(null);
  const [leftToolSlot, setLeftToolSlot] = useState<HTMLDivElement | null>(null);
  const [rightToolSlot, setRightToolSlot] = useState<HTMLDivElement | null>(null);
  // Where an old version's banner stands in each pane: above the pane's
  // scroller, with the pane's other banners.
  const [leftBannerSlot, setLeftBannerSlot] = useState<HTMLDivElement | null>(null);
  const [rightBannerSlot, setRightBannerSlot] = useState<HTMLDivElement | null>(null);
  // Which pane the pointer is over — the scroll-sync publisher. Only the
  // hovered pane broadcasts its scrolls; the other only follows, so the two
  // can never feed back.
  const hoverSideRef = useRef<PaneSide | null>(null);
  // Echo suppression for programmatic wrap scrolls (html panes suppress
  // bridge-side): a pane whose scrollTop we just set ignores its own scroll
  // events for a beat.
  const scrollMuteRef = useRef<Record<PaneSide, number>>({ left: 0, right: 0 });
  const editorAreaRef = useRef<HTMLDivElement | null>(null);
  // Live tab-drag drop target (dragging a tab out of the bar over the editor
  // area): which half is armed. null = no drag in progress.
  const [tabDrop, setTabDrop] = useState<{ tabId: string; side: PaneSide | null } | null>(
    null,
  );

  // The pane on screen whose editor is known by `noteKey` (sheets.ts): the
  // focused one for the active tab, the other one for what a split shows.
  const wrapOfKey = useCallback((noteKey: string): HTMLElement | null => {
    const s = splitRef.current;
    if (noteKey === activeIdRef.current) return wrapElsRef.current[s ? otherSide(s.side) : "left"];
    return s && companionScrollKey(s) === noteKey ? wrapElsRef.current[s.side] : null;
  }, []);
  // The place an editor's pane is at, kept for what the editor shows: its
  // note, or one of the note's sheets. Kept by what is at the top of the
  // pane, not by how far it is scrolled (panePlace.ts).
  const keepScroll = useCallback((noteKey: string, wrap: HTMLElement) => {
    const sheet = sheetShownAt(sheetsRef.current, sheetShownRef.current, noteKey);
    if (sheet) sheetScrollsRef.current.set(sheetScrollKey(noteKey, sheet.id), placeIn(wrap));
    else scrollPositionsRef.current.set(noteKey, placeIn(wrap));
  }, []);
  // And put back, once the editor is ready: held while the note settles.
  const putScroll = useCallback((noteKey: string | null, wrap: HTMLElement) => {
    const sheet = noteKey ? sheetShownAt(sheetsRef.current, sheetShownRef.current, noteKey) : null;
    const at = !noteKey ? null : sheet ? sheetScrollsRef.current.get(sheetScrollKey(noteKey, sheet.id)) : scrollPositionsRef.current.get(noteKey);
    showPlace(wrap, at ?? START);
  }, []);

  const setSplitState = useCallback((next: SplitPane | null) => {
    // A note's second view is gone with the split that showed it, and with
    // it which sheet that view was on.
    const was = splitRef.current;
    if (was && !was.doc && (!next || next.doc || next.tabId !== was.tabId)) {
      adoptSheetShown(withShown(sheetShownRef.current, mirrorKey(was.tabId), null));
    }
    splitRef.current = next;
    setSplit(next);
    sessionSplit = next ? { tabId: next.tabId, view: next.view, side: next.side } : null;
    writeStoredSession(tabsRef.current, activeIdRef.current);
  }, [adoptSheetShown]);

  // Re-seed the same-doc mirror pane from `content` (autosave commits,
  // reloads, view flips): capture where the reader was, remount at the new
  // content, land back at the same offset via the editor's onReady. Lives up
  // here (state-block dependencies only) so writeToDisk can depend on it.
  const refreshMirror = useCallback((content: string) => {
    if (mirrorRef.current.content === content) return;
    const s = splitRef.current;
    if (s && !s.doc && s.view === "md") {
      const wrap = wrapElsRef.current[s.side];
      if (wrap) keepScroll(companionScrollKey(s), wrap);
    }
    setMirror((m) => ({ content, seq: m.seq + 1 }));
  }, [keepScroll]);
  // After a save of the live editor's: the mirror takes up that editor's
  // document where it stands (the editor's `follow`), which changes only
  // what differs and leaves the pane where it is. Made again from `content`
  // only where it cannot follow.
  const followMirror = useCallback((content: string) => {
    if (mirrorRef.current.content === content) return;
    const live = editorRef.current?.document();
    if (live != null && mirrorEditorRef.current?.follow(live)) {
      // What the mirror would be made from, were it made again.
      setMirror((m) => ({ content, seq: m.seq }));
      return;
    }
    refreshMirror(content);
  }, [refreshMirror]);

  // The split operations live below (they need the whole document
  // machinery); earlier callers (switchTab, openWorkspace) reach them
  // through these refs — the reloadFromDiskRef pattern.
  const swapFocusRef = useRef<(toFocusSide?: PaneSide) => Promise<void>>(
    () => Promise.resolve(),
  );
  const splitSameDocRef = useRef<(side?: PaneSide, view?: DocView) => Promise<void>>(
    () => Promise.resolve(),
  );
  const openInPaneRef = useRef<(tabId: string, side: PaneSide, view?: DocView) => Promise<void>>(
    () => Promise.resolve(),
  );
  // A page's tab becoming its note's (`takeNote`, below the tab operations it
  // uses): the loaders above them find a page that has a note now.
  const takeNoteRef = useRef<(tabId: string, note: string) => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch {
      // ignore
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(SYNC_SCROLL_STORAGE_KEY, syncScroll ? "1" : "0");
    } catch {
      // ignore
    }
  }, [syncScroll]);

  useEffect(() => {
    try {
      localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, String(splitRatio));
    } catch {
      // ignore
    }
  }, [splitRatio]);

  // Defensive janitor: a split whose tab vanished (bulk tab mutations that
  // bypass closeTab) renders as no split; drop the record too.
  useEffect(() => {
    if (split && !tabs.some((t) => t.id === split.tabId)) setSplitState(null);
  }, [split, tabs, setSplitState]);

  // In-app auto-update: quiet check on launch, plus manual re-check / one-click
  // install from the Settings menu. See updater.ts.
  const update = useUpdateCheck();

  // The name comments are signed with outside a workspace: the backend's to
  // say (on a Mac, the Mac's own name). Seeded once; the fallback holds
  // until then. In a workspace they are signed as the person (`commentAuthor`).
  const [deviceName, setDeviceName] = useState("This Mac");
  useEffect(() => {
    void backend
      .authorName()
      .then(setDeviceName)
      .catch(() => {});
  }, []);

  // The cloud: every connected workspace's status, as the engine reports it
  // — one array, replaced whole on every `cloud-status` event (src/cloud.ts).
  // Everything cloud-shaped in the UI derives from this and nothing else.
  const [cloudStatuses, setCloudStatuses] = useState<CloudStatus[]>([]);
  useEffect(() => {
    let live = true;
    void backend.cloud.status()
      .then((s) => {
        if (live) setCloudStatuses(s);
      })
      .catch(() => {});
    const un = backend.cloud.onStatus((s) => {
      if (live) setCloudStatuses(s);
    });
    return () => {
      live = false;
      un();
    };
  }, []);
  const cloudForRoot = useMemo(
    () => cloudForWorkspace(cloudStatuses, workspaceRoot),
    [cloudStatuses, workspaceRoot],
  );
  // The same, for what runs later and must not be made again with every
  // status: a question asked before a move, a notification chosen.
  const cloudForRootRef = useRef(cloudForRoot);
  cloudForRootRef.current = cloudForRoot;
  // Who a comment written in this window is by: in a workspace, the person,
  // by the name the others there know them by; in a folder that is none, or
  // before the domain has named them, this device.
  const commentAuthor = signsAs(cloudForRoot) ?? deviceName;
  // A domain's worker turns this app away (a release marked mandatory, once
  // the domain runs its worker): UpdateRequired covers the window until the
  // update is in.
  const turnedAwayBy = useMemo(
    () => [...new Set(cloudStatuses.filter((s) => s.phase === "app-outdated").map((s) => s.domain))],
    [cloudStatuses],
  );
  const updateRequired = !!update && turnedAwayBy.length > 0;
  // The window's shortcuts reach nothing beneath the cover either.
  const updateRequiredRef = useRef(updateRequired);
  useEffect(() => {
    updateRequiredRef.current = updateRequired;
  }, [updateRequired]);
  // The folder the sidebar's first list is: a connected workspace's Library,
  // its top being in no section, or a folder that is not connected itself.
  // Where something new lands when nothing says where, and whose version
  // history the folder's own is (a connected top has none).
  const libraryDir = workspaceRoot && cloudForRoot ? libraryDirOf(workspaceRoot) : workspaceRoot;
  // The workspace's documents, for links between them: what a link to one
  // opens and shows (src/linkMark.ts) and what the `@` list offers, with
  // what changed lately first. Read again whenever the tree is
  // (`treeRefreshToken`: a sync applied, a move, the window's focus); an
  // unchanged list keeps its index, so open notes relink only for a change.
  const [listedDocs, setListedDocs] = useState<{ root: string; index: DocumentIndex; recent: string[] } | null>(null);
  const syncsHere = cloudForRoot != null;
  useEffect(() => {
    if (!workspaceRoot) return;
    let live = true;
    const root = workspaceRoot;
    void Promise.all([
      backend.documents.documents(root),
      syncsHere && backend.sync
        ? backend.sync
            .recent(root, 50)
            .then((r) => r.files.map((f) => f.path))
            .catch((): string[] => [])
        : [],
    ])
      .then(([list, recent]) => {
        if (!live) return;
        setListedDocs((prev) =>
          prev && prev.root === root && sameDocuments(prev.index.list, list) && prev.recent.join("\n") === recent.join("\n")
            ? prev
            : { root, index: prev && prev.root === root && sameDocuments(prev.index.list, list) ? prev.index : indexDocuments(list), recent },
        );
      })
      .catch((e) => console.error("listing the documents failed", e));
    return () => {
      live = false;
    };
  }, [workspaceRoot, treeRefreshToken, syncsHere]);
  const workspaceDocs = listedDocs && listedDocs.root === workspaceRoot ? listedDocs.index : null;
  const recentDocs = listedDocs && listedDocs.root === workspaceRoot ? listedDocs.recent : NO_RECENT;
  // The workspace's people, whom a mention can mean (src/docPeople.ts):
  // read with the documents, as its backend holds them, and asked for anew
  // when an `@` list opens (`fresh`), so somebody invited a minute ago is
  // in it. None in a folder that doesn't sync.
  const [directory, setDirectory] = useState<{
    root: string;
    people: Person[];
    bots: Person[];
    /** The agents among them, and the reader's own that can be called. */
    agents: Person[];
    callable: Person[];
  } | null>(null);
  const readDirectory = useCallback(
    (fresh: boolean) => {
      if (!workspaceRoot || !syncsHere) return;
      const root = workspaceRoot;
      void backend.cloud
        .directory(root, fresh)
        .then((rows) => {
          const next = { root, people: peopleOf(rows), bots: botsOf(rows), agents: agentsOf(rows), callable: callable(rows) };
          setDirectory((prev) =>
            prev &&
            prev.root === root &&
            (["people", "bots", "agents", "callable"] as const).every((who) => samePersons(prev[who], next[who]))
              ? prev
              : next,
          );
        })
        .catch((e) => console.error("reading the people failed", e));
    },
    [workspaceRoot, syncsHere],
  );
  useEffect(() => readDirectory(false), [readDirectory, treeRefreshToken]);
  const askForPeople = useCallback(() => readDirectory(true), [readDirectory]);
  const workspacePeople = directory && syncsHere && directory.root === workspaceRoot ? directory.people : null;
  const workspaceBots = directory && syncsHere && directory.root === workspaceRoot ? directory.bots : NO_PEOPLE;
  const workspaceAgents = directory && syncsHere && directory.root === workspaceRoot ? directory.agents : NO_PEOPLE;
  const callableAgents = directory && syncsHere && directory.root === workspaceRoot ? directory.callable : NO_PEOPLE;
  useEffect(() => {
    peopleRef.current = workspacePeople ?? [];
  }, [workspacePeople]);
  // Whom an id of this workspace names: a person or an agent, and whether
  // it is the person here.
  const meId = cloudForRoot?.meId ?? null;
  const whoIs = useCallback(
    (id: string | null): Maker | null => {
      if (id === null) return null;
      const person = workspacePeople?.find((p) => p.id === id);
      if (id === meId) return { name: person?.name ?? "", agent: false, me: true };
      const found = person ?? workspaceBots.find((p) => p.id === id);
      return found ? { name: found.name, agent: !person, me: false } : null;
    },
    [meId, workspacePeople, workspaceBots],
  );

  // The workspaces this Mac belongs to — every connected one has an engine,
  // so the statuses are the list. What the sidebar's switcher shows.
  const myWorkspaces = useMemo(
    () => cloudStatuses.map((s) => ({ root: s.root, name: s.name, domain: s.domain })),
    [cloudStatuses],
  );
  // The pages of the open workspace, for the glyph on a live page's tab.
  const livePaths = useMemo(() => livePathsOf(cloudForRoot), [cloudForRoot]);
  // The cloud surfaces: the Cloud window on one of its pages (null: closed),
  // the setup wizard (connect this folder, or open a workspace from a
  // domain), and the transient notices. The held mass-deletion's paths ride
  // the event that announced it; the Sync page lists them.
  const [cloudPage, setCloudPage] = useState<CloudPage | null>(null);
  const [cloudIntegration, setCloudIntegration] = useState<IntegrationAt>(null);
  const [cloudAgent, setCloudAgent] = useState<AgentAt>(null);
  const [cloudSetup, setCloudSetup] = useState<CloudSetupMode | null>(null);
  // The workspace's own surfaces, reached from its menu and its sections:
  // the Share dialog, with the folder or the document it is open on.
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  // A private library's dialog: one to make, or the people of one.
  const [libraryDialog, setLibraryDialog] = useState<LibraryTarget | null>(null);
  // Where something shared was when this window gave it up — left it, or
  // deleted it — so its going is not told back as news (`leaveSpaceFolder`).
  const givenUpRef = useRef<Set<string>>(new Set());
  // A question with one safe answer, asked in the app's own chrome and
  // answered once (`askUser`).
  const [question, setQuestion] = useState<Question | null>(null);
  const askUser = useCallback(
    (q: Omit<Question, "answer">) => new Promise<boolean>((answer) => setQuestion({ ...q, answer })),
    [],
  );
  // Version history: which document's rail is
  // open, and which of its versions is showing in the document area instead
  // of the live editor. `historyToken` re-reads the rail after a restore
  // adds rows to it.
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  // `docPath` is the document the version belongs to — normally the one the
  // rail is open on, but *Recently deleted* previews a file that has no tab
  // to stand in, and that one is `detached`: it shows over whatever pane is
  // focused, because there is nowhere else for it to be.
  const [versionPreview, setVersionPreview] = useState<
    { version: ShownVersion; by: string | null; root: string; docPath: string; detached?: boolean } | null
  >(null);
  const [historyToken, setHistoryToken] = useState(0);
  // The workspace timeline (a modal) and the deleted files (a sidebar
  // column). The app owns the deleted list: the sidebar's row needs the
  // same count, and reading it costs a walk of the retained snapshots.
  // Each is for one folder with a history of its own: the workspace, or a
  // section of it — its folder is what `historyRoot` and `deletedFor` hold.
  const [historyRoot, setHistoryRoot] = useState<string | null>(null);
  const [deletedFiles, setDeletedFiles] = useState<DeletedFile[]>([]);
  // The private libraries left with nobody, for the superadmin: theirs to
  // take over from Library's list of what was deleted. Asked of the domain
  // (`unownedToken` asks again): nothing of one is on any device.
  const [unowned, setUnowned] = useState<CloudUnowned[]>([]);
  const [unownedToken, setUnownedToken] = useState(0);
  // What Library's list holds besides its own deleted files: the private
  // libraries this person can restore, and those they can take over.
  const goneLibraries = useMemo(() => deletedLibraries(cloudForRoot), [cloudForRoot]);
  // A document's files are one row, and one in the count.
  const deletedCount = useMemo(
    () => deletedDocuments(deletedFiles).length + goneLibraries.length + unowned.length,
    [deletedFiles, goneLibraries, unowned],
  );
  const [deletedFor, setDeletedFor] = useState<string | null>(null);
  const [sectionDeleted, setSectionDeleted] = useState<DeletedIn[]>([]);
  // Every store's status — the settings surface's whole model, the same way
  // the cloud statuses are the Cloud window's.
  const [versionStatuses, setVersionStatuses] = useState<VersionsStatus[]>([]);
  const [versionsSettingsOpen, setVersionsSettingsOpen] = useState(false);
  const historyForRef = useRef<string | null>(null);
  // What ⌥⇧⌘H opens history for: the active tab's file. An untitled note has
  // no history.
  const historyTargetRef = useRef<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pendingDeletes, setPendingDeletes] = useState<CloudPendingDeletesEvent | null>(null);
  // The last many-new-documents question, and the notice asking it while it
  // is up — one at a time, gone once it is answered anywhere.
  const [pendingAdds, setPendingAdds] = useState<CloudPendingAddsEvent | null>(null);
  const addsToastRef = useRef<number | null>(null);
  const toastSeq = useRef(0);
  const pushToast = useCallback((tone: ToastTone, text: string, ...actions: ToastAction[]): number => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    // What is on its way stays until it is here.
    const fades = tone !== "busy" && actions.length === 0;
    setToasts((ts) => [...ts.slice(-3), { id, tone, text, actions, fades } satisfies Toast]);
    return id;
  }, []);
  // News the Notifications list keeps: said once, with a way to it, and gone
  // on its own.
  const pushNews = useCallback((text: string, action: ToastAction) => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToasts((ts) => [...ts.slice(-3), { id, tone: "info", text, actions: [action], fades: true } satisfies Toast]);
  }, []);
  const dismissToast = useCallback(
    (id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)),
    [],
  );
  // The notices of linked pages on their way here (`awaitPage`): one the
  // person dismissed is no longer waited for.
  const awaitedRef = useRef(new Set<number>());
  const closeToast = useCallback(
    (id: number) => {
      awaitedRef.current.delete(id);
      dismissToast(id);
    },
    [dismissToast],
  );
  // The Cloud window, on `page`, or where it opens of itself: on the worker
  // when the gear's badge is for it, else on Sync.
  const openCloud = useCallback((page?: CloudPage) => {
    setCloudIntegration(null);
    setCloudAgent(null);
    setCloudPage(page ?? cloudOpening(cloudForRootRef.current, backend.worker != null));
  }, []);
  // The webhook of one of the reader's agents, in it.
  const openWebhook = useCallback((agent: { id: string; name: string }) => {
    setCloudAgent({ page: "webhook", ...agent });
    setCloudPage("agents");
  }, []);
  // Stopping from the sidebar is immediate and undoable: the toast's Undo
  // publishes the same path again under the same slug.
  const stopPublishing = useCallback(
    (page: PublicPage) => {
      const root = workspaceRoot;
      if (!root) return;
      const abs = `${root}/${page.path}`;
      void backend.cloud.unpublish(root, page.slug)
        .then(() =>
          pushToast("info", `Stopped publishing ${basename(page.path)}.`, {
            label: "Undo",
            run: () =>
              void backend.cloud.publish(abs, {
                slug: page.slug,
                title: page.title ?? undefined,
                desc: page.desc ?? undefined,
              }).catch((e) => pushToast("error", `Couldn't publish again: ${errText(e)}`)),
          }),
        )
        .catch((e) => pushToast("error", `Couldn't stop publishing: ${errText(e)}`));
    },
    [workspaceRoot, pushToast],
  );


  // The SVG of a rendered figure (a flowchart or an svg drawing) opened
  // in the zoom/pan canvas; null when closed. Set by the `dk-figure-expand`
  // event a figure's expand chip fires (src/figureBlock.ts).
  const [zoomDiagramSvg, setZoomDiagramSvg] = useState<string | null>(null);

  // A rendered figure's expand chip fires this with its SVG; open the
  // zoom/pan canvas on it.
  useEffect(() => {
    const onExpand = (e: Event) => {
      const detail = (e as CustomEvent<{ svg?: string }>).detail;
      if (detail && typeof detail.svg === "string") setZoomDiagramSvg(detail.svg);
    };
    window.addEventListener("dk-figure-expand", onExpand);
    return () => window.removeEventListener("dk-figure-expand", onExpand);
  }, []);

  // The entity meta a markdown save carries for a document that is NOT the
  // active one (a background flush after a focus swap, a web-edit pull), so
  // that it goes in the same save as the text: its own meta as the disk has
  // it, with this save's thread bodies, keeping the sections this save
  // doesn't own — html threads, table widths, foreign records — and any
  // orphaned bodies whose marker is still missing from the given hybrid
  // markdown. Its text's link records are this save's (`links`, from the
  // editor), and so are its text's person records (`people`), each beside
  // the ones its comments and its person tags use. Undefined for a document
  // that has no meta and needs none.
  const metaWithMdThreads = useCallback(
    async (
      target: string,
      hybridMd: string,
      mthreads: MdThread[],
      links: LinkRecord[],
      people: PersonRecord[],
    ): Promise<string | undefined> => {
      const { meta: base, metaExists: exists } = metaOf(await backend.documents.meta(target));
      const rooted = new Set(mthreads.map((t) => t.id));
      const ids = markerIds(hybridMd);
      const kept = [...mthreads, ...base.mthreads.filter((t) => !rooted.has(t.id) && !ids.has(t.id))];
      const bodies = bodiesOf(base.hthreads, kept);
      const out: EntityMeta = {
        hthreads: base.hthreads,
        mthreads: kept,
        tcols: base.tcols,
        links: sidecarLinks(links, bodies, base.links, target),
        people: peopleForSidecar(people, [...bodies, ...personTagMentions(hybridMd, tagListRef.current)], base.people, peopleRef.current),
        foreign: base.foreign,
      };
      return metaIsEmpty(out) && !exists ? undefined : serializeEntityMeta(out);
    },
    [sidecarLinks],
  );


  // In-file find (⌘F): a bar over the editor that drives the ProseMirror search
  // plugin through the editor ref. `findInfo` mirrors the plugin's match count +
  // current index for the "3/12" readout.
  const editorRef = useRef<EditorHandle>(null);
  // Bring the app's copy of the active document up to the editor's. The
  // editor reports its text on a short debounce of its own, so for a moment
  // after a keystroke the app is behind; anything about to write that copy,
  // or to decide something on it — whether a note has text, what to call it
  // — asks the editor to report now. The report arrives through the editor's
  // own onChange, so it is held to the same rule as any other: only the
  // instance the document was loaded for is heard (see onMarkdownChange).
  const catchUpWithEditor = useCallback(() => {
    editorRef.current?.flushMarkdown();
  }, []);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findInfo, setFindInfo] = useState<SearchInfo>({ count: 0, current: 0 });
  const [findFocusToken, setFindFocusToken] = useState(0);
  // Mirror of findQuery so the global keydown handler can read it (to clear an
  // active highlight on Esc) without re-registering the listener every keystroke.
  const findQueryRef = useRef("");
  useEffect(() => {
    findQueryRef.current = findQuery;
  }, [findQuery]);

  // Workspace search (⌘⇧F): the left sidebar toggles between the file tree
  // ("files") and a folder-wide search view ("search").
  const [sidebarMode, setSidebarMode] = useState<"files" | "search" | "deleted" | "notifications">("files");
  // Documents or the Drive (docs/drive.md, *What the apps show*): what
  // the sidebar's switch chose for this window, per workspace. The Drive
  // takes the documents' room; they stay mounted behind it.
  const [mainMode, setMainModeState] = useState<SidebarMode>(() => readMainMode(workspaceRoot));
  const setMainMode = useCallback(
    (mode: SidebarMode) => {
      setMainModeState(mode);
      writeMainMode(workspaceRoot, mode);
    },
    [workspaceRoot],
  );
  useEffect(() => setMainModeState(readMainMode(workspaceRoot)), [workspaceRoot]);
  // A workspace has a Drive to show when it is connected to a domain.
  const hasDrive = backend.drive !== undefined && cloudForRoot !== null && workspaceRoot !== null;
  const inDrive = hasDrive && mainMode === "drive";
  // A Drive file's link (docs/drive.md, *Links*): what the notes' chips
  // and cards know of a file is read for this window's workspace
  // (driveLinks.ts), and a link followed — a click in a note, a card's Show
  // in Drive, an open from outside the app — shows the Drive in the
  // documents' place with the file in its viewer, or selected in its folder.
  const driveDomain = hasDrive ? cloudForRoot.domain : null;
  const driveWsId = hasDrive ? cloudForRoot.wsId : null;
  const driveMe = hasDrive ? cloudForRoot.meId : null;
  useEffect(() => {
    driveLinks.setHome(
      workspaceRoot && driveDomain !== null && driveWsId !== null
        ? { root: workspaceRoot, domain: driveDomain, workspace: driveWsId, me: driveMe }
        : null,
    );
  }, [workspaceRoot, driveDomain, driveWsId, driveMe]);
  const openDriveLink = useCallback(
    (target: DriveTarget, how: DriveShowHow, page?: number) => {
      setMainMode("drive");
      driveStore.openLink(target, how, page);
    },
    [setMainMode],
  );
  useEffect(() => {
    driveLinks.setShower(openDriveLink);
    return () => driveLinks.setShower(null);
  }, [openDriveLink]);
  // Another document comes to the front: the documents are what is wanted.
  const frontBefore = useRef(activeId);
  useEffect(() => {
    if (frontBefore.current !== null && activeId !== null && activeId !== frontBefore.current) setMainModeState("documents");
    frontBefore.current = activeId;
  }, [activeId]);
  const [wsQuery, setWsQuery] = useState("");
  const [wsCase, setWsCase] = useState(false);
  const [wsFocusToken, setWsFocusToken] = useState(0);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    conflictRef.current = conflict;
  }, [conflict]);

  useEffect(() => {
    htmlContentRef.current = htmlContent;
  }, [htmlContent]);

  useEffect(() => {
    applyTheme(theme);
    // Native chrome (context menus, dialogs, tooltips) follows the window's
    // appearance, so it matches the theme rather than the OS. A chosen theme
    // pins it; "system" hands it back to the OS, because a pinned appearance
    // also pins prefers-color-scheme, which is what resolves "system".
    backend.windows?.setTheme(theme === "system" ? null : theme === "dark" ? "dark" : "light");
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
    // "System" follows a live OS appearance change.
    const query = darkSchemeQuery;
    if (theme !== "system" || !query) return;
    const onScheme = () => applyTheme("system");
    query.addEventListener("change", onScheme);
    return () => query.removeEventListener("change", onScheme);
  }, [theme]);

  useEffect(() => {
    applyFullWidth(fullWidth);
    try {
      localStorage.setItem(FULL_WIDTH_STORAGE_KEY, fullWidth ? "1" : "0");
    } catch {
      // ignore
    }
  }, [fullWidth]);

  // The markdown editor reads the factor straight off <html> (App.css); the
  // html rendition gets it as a prop, since only the bridge can reach inside
  // the sandboxed frame.
  useEffect(() => {
    document.documentElement.style.setProperty("--doc-zoom", String(docZoom));
    try {
      localStorage.setItem(DOC_ZOOM_STORAGE_KEY, String(docZoom));
    } catch {
      // ignore
    }
  }, [docZoom]);

  useEffect(() => {
    writeStoredSidebarOpen(sidebarOpen);
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(COMMENTS_VISIBLE_STORAGE_KEY, commentsVisible ? "1" : "0");
    } catch {
      // ignore
    }
  }, [commentsVisible]);

  // The count belongs to the mounted document; zero it on each editor remount
  // so a tab with no editor (HTML doc, welcome screen) can't keep showing the
  // previous doc's toggle.
  useEffect(() => {
    setCommentCount(0);
  }, [loadKey]);

  // Tell the backend which documents are on screen: the active one and the
  // split pane's. It answers with `onChange` when one of them, its sidecar
  // or the other half of its pair is written, comes or goes somewhere else,
  // and the change handler routes that by document. Told again whenever the
  // set changes.
  const refreshWatchSet = useCallback(async () => {
    const docs: string[] = [];
    const active = tabsRef.current.find((t) => t.id === activeIdRef.current);
    // An html-only document's html is its text.
    const activePath = pathRef.current ?? htmlPathRef.current;
    if (active?.kind === "file" && !active.missing && activePath) docs.push(activePath);
    const sd = splitRef.current?.doc;
    if (sd && sd.kind === "file" && !sd.missing && !isUnsupportedTab(sd)) docs.push(sd.path);
    try {
      await backend.documents.watch(docs);
    } catch (e) {
      console.error("watch failed", e);
    }
  }, []);

  // Compose the ACTIVE entity's full meta from the app refs. Every meta
  // write goes through this one composer — the html rail and the markdown
  // save path both mutate sections of the same file, and independent writers
  // would clobber each other's records.
  // Its link and person records: every one there is while the document has
  // text (which only a save of the text reads), with the ones its comments
  // and its person tags use, and for a page with no markdown, the ones its
  // comments use.
  const composeActiveMeta = useCallback((): EntityMeta => {
    const mthreads = [...mdThreadsRef.current, ...mdOrphansRef.current];
    const bodies = bodiesOf(htmlThreadsRef.current, mthreads);
    const named = pathRef.current ? personTagMentions(frontmatterRef.current, tagListRef.current) : [];
    return {
      hthreads: htmlThreadsRef.current,
      mthreads,
      tcols: tableWidthsRef.current,
      links: sidecarLinks(pathRef.current ? null : [], bodies, metaLinksRef.current, pathRef.current ?? htmlPathRef.current),
      people: peopleForSidecar(pathRef.current ? null : [], [...bodies, ...named], metaPeopleRef.current, peopleRef.current),
      foreign: metaForeignRef.current,
    };
  }, [sidecarLinks]);


  // `contents` is the editor's serialization — FULL CriticMarkup, and the
  // records line of its links and its mentions (src/linkMark.ts). What is
  // saved is the hybrid split: markers-only markdown plus thread-body, link
  // and person records in the entity meta (see metaFile.ts), the two as ONE
  // save. A body-only
  // edit (a reply typed in the rail) leaves the hybrid markdown
  // byte-identical and its text is not sent at all — only the meta moves.
  const writeToDisk = useCallback(async (target: string, contents: string): Promise<void> => {
    const { md: noteMd, records: textLinks, people: said } = splitLinkRecords(contents);
    const { md: hybrid, mthreads } = extractMarkdown(noteMd);
    const isActive = pathRef.current === target;
    // The link and person records this save leaves the active document
    // with, and the ones it had when the save began.
    let links: LinkRecord[] = [];
    const linksBefore = metaLinksRef.current;
    let people: PersonRecord[] = [];
    const peopleBefore = metaPeopleRef.current;
    // The editor never saw the document's frontmatter block; put it back,
    // byte for byte, in front of what it did see. Captured now, because the
    // active document can change while the write is in flight.
    const head = isActive ? frontmatterRef.current : "";
    // Never skip a document's FIRST write (no snapshot = nothing saved yet:
    // an untitled note's buffer only exists once something is typed).
    const mdUnchanged =
      isActive &&
      snapshotRef.current !== null &&
      hybrid === lastDiskMdRef.current &&
      head === diskHeadRef.current;
    // This save's extraction is the live thread-body set; an orphan whose
    // marker came back (undo, paste) is live again and leaves the orphan
    // list.
    const rooted = new Set(mthreads.map((t) => t.id));
    const ids = markerIds(hybrid);
    const stillOrphan = (t: MdThread) => !rooted.has(t.id) && !ids.has(t.id);
    // The meta as it stands once this text is down, composed now: the other
    // sections are the active document's, and only while it IS the active
    // one are they in the app's refs. Deleting the last thread empties the
    // meta rather than leaving it stale; a document that never had one never
    // gets one.
    let meta: string | undefined;
    try {
      if (isActive) {
        const kept = [...mthreads, ...mdOrphansRef.current.filter(stillOrphan)];
        const bodies = bodiesOf(htmlThreadsRef.current, kept);
        links = sidecarLinks(textLinks, bodies, metaLinksRef.current, target);
        people = peopleForSidecar(said, [...bodies, ...personTagMentions(head, tagListRef.current)], metaPeopleRef.current, peopleRef.current);
        const next: EntityMeta = { ...composeActiveMeta(), mthreads: kept, links, people };
        if (!metaIsEmpty(next) || htmlSidecarExistsRef.current) meta = serializeEntityMeta(next);
        // Until this save is down, a meta-only write keeps the records of
        // both texts: whichever is on disk then has its own.
        metaLinksRef.current = unionRecords(metaLinksRef.current, links);
        metaPeopleRef.current = unionRecords(metaPeopleRef.current, people);
      } else {
        meta = await metaWithMdThreads(target, hybrid, mthreads, textLinks, said);
      }
      const saved =
        mdUnchanged && meta === undefined
          ? null
          : await backend.documents.save(
              target,
              { text: mdUnchanged ? undefined : head + hybrid, meta },
              snapshotRef.current,
            );
      const newSnapshot = saved?.rev ?? null;
      // The active tab may have switched while this write was in flight (e.g. a
      // flush of the previous doc resolving after switching tabs). Only commit
      // baseline state if `target` is still the active path — but if the doc
      // was DEMOTED to the split pane meanwhile (focus swap), its stashed
      // record must adopt the write, or promoting it back would carry a stale
      // snapshot and the next autosave would false-conflict.
      if ((pathRef.current) !== target) {
        const s = splitRef.current;
        if (s?.doc && s.doc.path === target && newSnapshot) {
          companionMdRef.current.baseline = contents;
          setSplitState({
            ...s,
            doc: { ...s.doc, snapshot: newSnapshot, contents, dirty: false },
          });
        }
        return;
      }
      if (newSnapshot) {
        snapshotRef.current = newSnapshot;
        lastDiskMdRef.current = hybrid;
        diskHeadRef.current = head;
      }
      if (saved || meta === undefined) {
        // What it wrote, and whatever was picked in a comment's box while
        // it was on its way: that is the next write's.
        const linked = new Set([...linksBefore, ...links].map((r) => r.id));
        const linksLanded = [...links, ...metaLinksRef.current.filter((r) => !linked.has(r.id))];
        metaLinksRef.current = linksLanded;
        setLinkRecords((prev) => (sameLinks(prev, linksLanded) ? prev : linksLanded));
        const known = new Set([...peopleBefore, ...people].map((r) => r.id));
        const landed = [...people, ...metaPeopleRef.current.filter((r) => !known.has(r.id))];
        metaPeopleRef.current = landed;
        setPersonRecords((prev) => (samePeople(prev, landed) ? prev : landed));
      }
      lastSavedRef.current = contents;
      mdThreadsRef.current = mthreads;
      // Read again, not kept from above: the rail may have changed the
      // orphans while the save was in flight.
      if (mdOrphansRef.current.some((t) => !stillOrphan(t))) {
        const remaining = mdOrphansRef.current.filter(stillOrphan);
        mdOrphansRef.current = remaining;
        setMdOrphans(remaining);
      }
      if (meta !== undefined && saved) htmlSidecarExistsRef.current = true;
      if (currentMarkdownRef.current === contents) setDirty(false);
      // A same-document mirror pane tracks the live editor through its
      // autosaves — the cheapest safe point to sync two Milkdown instances.
      {
        const s = splitRef.current;
        if (s && !s.doc && s.tabId === activeIdRef.current && s.view === "md") {
          followMirror(contents);
        }
      }
    } catch (e) {
      if ((pathRef.current) !== target) {
        const s = splitRef.current;
        if (s?.doc && s.doc.path === target && e instanceof SaveConflict) {
          setSplitState({
            ...s,
            doc: { ...s.doc, conflict: { theirs: e.current }, dirty: true },
          });
        }
        return;
      }
      if (e instanceof SaveConflict) {
        setConflict({ theirs: e.current });
      } else {
        console.error("autosave failed", e);
      }
    }
  }, [setSplitState, followMirror, metaWithMdThreads, composeActiveMeta, sidecarLinks]);

  // The active document's write in flight, if one is: a tag change waits for
  // it, so the two never go out over the same rev.
  const savingRef = useRef<Promise<void>>(Promise.resolve());
  const scheduleAutosave = useCallback(() => {
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      if (conflictRef.current) return; // pause autosave while a conflict is unresolved
      const target = pathRef.current;
      if (!target) return;
      const snapshot = currentMarkdownRef.current;
      if (snapshot === lastSavedRef.current) return;
      savingRef.current = writeToDisk(target, snapshot);
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [writeToDisk]);

  // Returns the write promise so callers that must not outrun the write (the
  // quit flush) can await it; fire-and-forget callers just ignore the result.
  // The editor's latest text is taken first (see catchUpWithEditor): a flush
  // that wrote the app's copy as it stood could miss the last keystrokes.
  const flushPendingAutosave = useCallback((): Promise<void> => {
    catchUpWithEditor();
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const target = pathRef.current;
    if (!target) return Promise.resolve();
    const snapshot = currentMarkdownRef.current;
    if (snapshot === lastSavedRef.current) return Promise.resolve();
    savingRef.current = writeToDisk(target, snapshot);
    return savingRef.current;
  }, [catchUpWithEditor, writeToDisk]);

  /* ---------- HTML rendition comments: meta load/save ----------
     The rendition's threads live in the entity meta file beside the document
     (hthread records — see htmlComments.ts and metaFile.ts) and follow the
     autosave pattern: HtmlView hands the app a new thread list, the app
     debounces a write. Writes are unconditional (last write wins) — the meta
     is append-mostly and low-stakes, and the watcher covers concurrent
     external edits by reloading whenever the file changes under us with no
     local write pending. */

  const applyHtmlThreads = useCallback((threads: HtmlThread[]) => {
    htmlThreadsRef.current = threads;
    setHtmlThreads(threads);
  }, []);

  // Adopt a width set as the active document's. The state half only matters
  // at the next editor MOUNT (the prop is read once); the ref half is what
  // every meta write composes from.
  const adoptTableWidths = useCallback((cols: TableCols[]) => {
    tableWidthsRef.current = cols;
    setTableWidths(cols);
  }, []);

  // Adopt a document's link records as the active one's: the ref the meta
  // writers read, and the editor's next mount.
  const adoptLinkRecords = useCallback((records: LinkRecord[]) => {
    metaLinksRef.current = records;
    setLinkRecords((prev) => (sameLinks(prev, records) ? prev : records));
  }, []);
  // And its person records: the same two, and what the rail draws its
  // comments' mentions by.
  const adoptPersonRecords = useCallback((records: PersonRecord[]) => {
    metaPeopleRef.current = records;
    setPersonRecords((prev) => (samePeople(prev, records) ? prev : records));
  }, []);

  // Read an entity's meta from disk WITHOUT touching the active-doc refs
  // (missing file = no comments yet). Never writes.
  const readEntityMeta = useCallback(
    async (docPath: string): Promise<{ meta: EntityMeta; metaExists: boolean }> =>
      metaOf(await backend.documents.meta(docPath).catch(() => null)),
    [],
  );

  // Install a meta as the ACTIVE entity's, into the app refs. The
  // markdown-side split into live threads vs orphans needs the markdown text
  // — callers that have it pass it; an html-only document parks every mthread
  // record as a hidden orphan (unreachable without a markdown side, but never
  // dropped). Synchronous, so a caller can check it is still the one loading
  // between reading the meta and installing it.
  const adoptEntityMeta = useCallback(
    (meta: EntityMeta, metaExists: boolean, md: string | null) => {
      htmlSidecarExistsRef.current = metaExists;
      applyHtmlThreads(meta.hthreads);
      adoptTableWidths(meta.tcols);
      adoptLinkRecords(meta.links);
      adoptPersonRecords(meta.people);
      metaForeignRef.current = meta.foreign;
      if (md !== null) {
        const ids = markerIds(md);
        mdThreadsRef.current = meta.mthreads.filter((t) => ids.has(t.id));
        const orphans = meta.mthreads.filter((t) => !ids.has(t.id));
        mdOrphansRef.current = orphans;
        setMdOrphans(orphans);
      } else {
        mdThreadsRef.current = [];
        mdOrphansRef.current = meta.mthreads;
        setMdOrphans([]);
      }
    },
    [applyHtmlThreads, adoptTableWidths, adoptLinkRecords, adoptPersonRecords],
  );

  // Read an entity's meta and install it as the active one's (no document =
  // no meta).
  const loadEntityMeta = useCallback(
    async (docPath: string | null, md: string | null): Promise<EntityMeta> => {
      if (!docPath) {
        adoptEntityMeta(emptyMeta(), false, null);
        return emptyMeta();
      }
      const { meta, metaExists } = await readEntityMeta(docPath);
      adoptEntityMeta(meta, metaExists, md);
      return meta;
    },
    [adoptEntityMeta, readEntityMeta],
  );

  const writeSidecarNow = useCallback(async () => {
    const docPath = pathRef.current ?? htmlPathRef.current;
    if (!docPath) return;
    const meta = composeActiveMeta();
    // Deleting the last thread empties the file rather than deleting it (the
    // only remover the app has is the Trash — too loud for a sidecar); a doc
    // that never had comments never gets one.
    if (metaIsEmpty(meta) && !htmlSidecarExistsRef.current) return;
    try {
      await backend.documents.save(docPath, { meta: serializeEntityMeta(meta) }, null);
      htmlSidecarExistsRef.current = true;
    } catch (e) {
      console.error("comment save failed", e);
    }
  }, [composeActiveMeta]);

  const scheduleSidecarWrite = useCallback(() => {
    if (sidecarWriteTimerRef.current != null) {
      window.clearTimeout(sidecarWriteTimerRef.current);
    }
    sidecarWriteTimerRef.current = window.setTimeout(() => {
      sidecarWriteTimerRef.current = null;
      void writeSidecarNow();
    }, 400);
  }, [writeSidecarNow]);

  // Land a pending sidecar write before anything that retargets
  // htmlPathRef (tab switch, close, quit) — mirrors flushPendingAutosave.
  const flushSidecarWrite = useCallback((): Promise<void> => {
    if (sidecarWriteTimerRef.current == null) return Promise.resolve();
    window.clearTimeout(sidecarWriteTimerRef.current);
    sidecarWriteTimerRef.current = null;
    return writeSidecarNow();
  }, [writeSidecarNow]);



  // HtmlView reports every thread mutation here; disk follows.
  const onHtmlThreadsChange = useCallback(
    (next: HtmlThread[]) => {
      applyHtmlThreads(next);
      scheduleSidecarWrite();
    },
    [applyHtmlThreads, scheduleSidecarWrite],
  );

  // Orphaned markdown threads (meta records whose marker left the document)
  // live outside the editor; the rail's mutations on them land here and go
  // straight to the entity meta.
  const mutateMdOrphans = useCallback(
    (fn: (prev: MdThread[]) => MdThread[]) => {
      const next = fn(mdOrphansRef.current);
      mdOrphansRef.current = next;
      setMdOrphans(next);
      scheduleSidecarWrite();
    },
    [scheduleSidecarWrite],
  );

  const mdOrphanOps = useMemo(
    () => ({
      threads: mdOrphans,
      onReply: (id: string, author: string, body: string) => {
        const clean = sanitizeBody(body);
        if (!clean) return;
        const at = Date.now();
        mutateMdOrphans((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  comments: [
                    ...t.comments,
                    { author: sanitizeAuthor(author), at, body: clean },
                  ],
                }
              : t,
          ),
        );
        onSaidRef.current({ thread: id, at, body: clean, was: "" });
      },
      onDeleteThread: (id: string) =>
        mutateMdOrphans((prev) => prev.filter((t) => t.id !== id)),
      onDeleteReply: (id: string, index: number) =>
        mutateMdOrphans((prev) =>
          prev.map((t) =>
            t.id === id && index > 0 && index < t.comments.length
              ? { ...t, comments: t.comments.filter((_, i) => i !== index) }
              : t,
          ),
        ),
      onUpdateBody: (id: string, index: number, body: string) => {
        const was = mdOrphansRef.current.find((t) => t.id === id)?.comments[index];
        if (!was) return;
        const entry = { ...was, body: sanitizeBody(body) };
        mutateMdOrphans((prev) => prev.map((t) => (t.id === id ? { ...t, comments: t.comments.map((c, i) => (i === index ? entry : c)) } : t)));
        onSaidRef.current({ thread: id, at: entry.at, body: entry.body, was: was.body });
      },
    }),
    [mdOrphans, mutateMdOrphans],
  );

  // The focused pane's side: always opposite the split pane; left otherwise.
  const focusedSideOf = (s: SplitPane | null): PaneSide =>
    s ? otherSide(s.side) : "left";

  // Snapshot the active tab's scroll offset — call this synchronously BEFORE
  // anything that remounts the editor (tab switch, external reload). In html
  // view the editor is hidden and the wrap doesn't scroll (the iframe scrolls
  // internally) — capturing would clobber the saved markdown offset with 0.
  const captureActiveScroll = useCallback(() => {
    const id = activeIdRef.current;
    if (!id || docViewRef.current === "html") return;
    const wrap = wrapElsRef.current[focusedSideOf(splitRef.current)];
    if (wrap) keepScroll(id, wrap);
  }, [keepScroll]);

  // Put the active tab back at its place. Runs from the editor's onReady
  // (the place is held while Crepe finishes laying the note out).
  const restoreActiveScroll = useCallback(() => {
    const id = activeIdRef.current;
    const wrap = wrapElsRef.current[focusedSideOf(splitRef.current)];
    if (!wrap) return;
    putScroll(id, wrap);
  }, [putScroll]);

  // Same pair for the companion pane (its editor remounts on external
  // reloads, view flips, and mirror refreshes); offsets live under
  // companionScrollKey.
  const captureCompanionScroll = useCallback(() => {
    const s = splitRef.current;
    if (!s || s.view !== "md") return;
    const wrap = wrapElsRef.current[s.side];
    if (wrap) keepScroll(companionScrollKey(s), wrap);
  }, [keepScroll]);

  const restoreCompanionScroll = useCallback(() => {
    const s = splitRef.current;
    if (!s) return;
    const wrap = wrapElsRef.current[s.side];
    if (!wrap) return;
    putScroll(companionScrollKey(s), wrap);
  }, [putScroll]);

  // Remount the FOCUSED pane's editor from the live machinery content.
  // Required with any layout change that moves the focused editor to the
  // other pane (React remounts it there): mounting from the stale
  // `initialMarkdown` state would resurrect the last LOADED content — and
  // the mount-time serialization would then autosave that stale text over
  // real edits. Callers MUST flushPendingAutosave() first: the remount
  // re-baselines on its mount serialization, so unflushed edits would
  // otherwise silently drop out of the save flow.
  const remountFocusedEditor = useCallback(() => {
    const id = activeIdRef.current;
    if (!id) return;
    setInitialMarkdown(currentMarkdownRef.current);
    baselineCapturedRef.current = false;
    bumpEditorSeq(id);
    setLoadKey((k) => k + 1); // re-applies find highlights, zeroes the comment count
  }, [bumpEditorSeq]);

  // Flip a tab's `missing` flag (in place) and persist the session.
  const setTabMissing = useCallback((id: string, missing: boolean) => {
    const cur = tabsRef.current;
    if (!cur.some((t) => t.id === id && !!t.missing !== missing)) return;
    const next = cur.map((t) =>
      t.id === id && t.kind !== "untitled" ? { ...t, missing: missing || undefined } : t,
    );
    tabsRef.current = next;
    setTabs(next);
    writeStoredSession(next, activeIdRef.current);
  }, []);

  // Pack the whole active-document state into a CompanionDoc — the demote
  // half of a focus swap, and the materializer that turns a same-document
  // split into a two-document one when the focused side moves on. Reads refs
  // only, so it's safe from any event handler.
  const stashActiveDoc = useCallback((): CompanionDoc => {
    const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
    return {
      path: tab?.path ?? "",
      kind: tab?.kind ?? "file",
      missing: tab?.missing === true,
      contents: currentMarkdownRef.current,
      snapshot: snapshotRef.current,
      htmlPath: htmlPathRef.current,
      hasHtml: htmlPathRef.current != null,
      htmlContent: htmlContentRef.current,
      threads: htmlThreadsRef.current,
      sidecarExists: htmlSidecarExistsRef.current,
      mdThreads: mdThreadsRef.current,
      mdOrphans: mdOrphansRef.current,
      tcols: tableWidthsRef.current,
      metaLinks: metaLinksRef.current,
      metaPeople: metaPeopleRef.current,
      metaForeign: metaForeignRef.current,
      head: frontmatterRef.current,
      conflict: conflictRef.current,
      dirty: dirtyRef.current,
    };
  }, []);

  // Read a document from disk into a CompanionDoc for the split pane. A
  // failed read yields a missing record (the pane shows the ghost state and
  // retry re-runs this).
  // `note`: the tab is a page whose note came beside it while it was not on
  // screen, which the caller hands to `takeNote` once the pane shows it.
  const loadCompanionDoc = useCallback(
    async (tab: Tab, viewPref?: DocView): Promise<{ doc: CompanionDoc; view: DocView; note: string | null }> => {
      const htmlOnly = tab.kind === "file" && isHtmlPath(tab.path);
      // No document in this pane: the file is gone (the ghost state), or it
      // is not a document and is never read (see isUnsupportedTab).
      const noDocument = (missing: boolean): { doc: CompanionDoc; view: DocView; note: null } => ({
        doc: {
          path: tab.path,
          kind: tab.kind,
          missing,
          contents: "",
          snapshot: null,
          htmlPath: null,
          hasHtml: false,
          htmlContent: null,
          threads: [],
          sidecarExists: false,
          mdThreads: [],
          mdOrphans: [],
          tcols: [],
          metaLinks: [],
          metaPeople: [],
          metaForeign: [],
          head: "",
          conflict: null,
          dirty: false,
        },
        view: "md",
        note: null,
      });
      if (holdsNoDocument(tab)) {
        return noDocument(!(await backend.documents.exists(tab.path).catch(() => false)));
      }
      let opened: LoadedDoc;
      try {
        opened = await openTabDoc(tab);
      } catch (e) {
        console.error("read failed", tab.path, e);
        return noDocument(true);
      }
      rememberView(tab.path, opened.view);
      const contents = opened.text;
      const snapshot = opened.rev;
      const htmlPath = htmlOnly ? tab.path : tab.kind === "file" ? opened.rendition : null;
      const view: DocView =
        htmlOnly ||
        (htmlPath != null &&
          (viewPref === "html" ||
            (viewPref === undefined && viewPrefsRef.current.get(tab.path) === "html")))
          ? "html"
          : "md";
      let htmlContentValue: string | null = null;
      if (view === "html" && htmlPath) {
        htmlContentValue = htmlOnly
          ? contents
          : await backend.documents
              .read(htmlPath)
              .then((r) => r.text)
              .catch(() => null);
      }
      // The pane's threads and thread bodies come from the entity meta; the
      // pane editor gets EXPANDED markdown — same read boundary as the
      // active document.
      const { meta, metaExists } = metaOf(opened.meta);
      // The frontmatter boundary again: this pane's editor is handed the body,
      // and the block rides along in the record.
      const fm = splitFrontmatter(htmlOnly ? "" : contents);
      const full = htmlOnly ? "" : expandMarkdown(fm.body, meta.mthreads).md;
      const ids = htmlOnly ? new Set<string>() : markerIds(fm.body);
      return {
        doc: {
          path: tab.path,
          kind: tab.kind,
          missing: false,
          contents: full,
          snapshot: htmlOnly ? null : snapshot,
          htmlPath,
          hasHtml: htmlPath != null,
          htmlContent: view === "html" ? htmlContentValue : null,
          threads: meta.hthreads,
          sidecarExists: metaExists,
          mdThreads: meta.mthreads.filter((t) => ids.has(t.id)),
          mdOrphans: htmlOnly
            ? meta.mthreads
            : meta.mthreads.filter((t) => !ids.has(t.id)),
          tcols: meta.tcols,
          metaLinks: meta.links,
          metaPeople: meta.people,
          metaForeign: meta.foreign,
          head: htmlOnly ? "" : fm.head,
          conflict: null,
          dirty: false,
        },
        view: view === "html" && htmlContentValue === null && !htmlOnly ? "md" : view,
        note: opened.note,
      };
    },
    [rememberView],
  );

  // A same-document split whose focused side is moving to ANOTHER tab: the
  // remaining pane keeps showing the outgoing document, so it needs its own
  // record from here on (a two-document companion). A markdown pane keeps
  // its place: its offset moves onto the tab key the companion editor
  // restores from.
  const materializeSameDocSplit = useCallback(() => {
    const s = splitRef.current;
    if (!s || s.doc || s.tabId !== activeIdRef.current) return;
    if (s.view === "md") {
      // What the pane showed, it goes on showing: the note, or the sheet of
      // it that the second view was on.
      adoptSheetShown(withShown(sheetShownRef.current, s.tabId, sheetShownRef.current[mirrorKey(s.tabId)] ?? null));
      const wrap = wrapElsRef.current[s.side];
      if (wrap) keepScroll(s.tabId, wrap);
    }
    setSplitState({ ...s, doc: stashActiveDoc() });
    companionMdRef.current = {
      md: currentMarkdownRef.current,
      baseline: lastSavedRef.current,
      baselined: true,
    };
  }, [setSplitState, stashActiveDoc, adoptSheetShown, keepScroll]);

  // Make `tab` the active document in the (single) editor: read its content from
  // disk, reset the per-doc refs, and remount the editor. Watch only real files.
  // A failed read doesn't drop the tab — it becomes a "ghost" (missing) tab with
  // no document loaded; a later activation retries and recovers automatically.
  const loadActiveContent = useCallback(async (tab: Tab) => {
    const ticket = ++loadTicketRef.current;
    const superseded = () => ticket !== loadTicketRef.current;
    loadedIdRef.current = null; // nobody's changes count until this load lands
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    // A pending comment write still targets the PREVIOUS document's sidecar
    // (htmlPathRef switches below) — land it first.
    await flushSidecarWrite();
    if (superseded()) return;
    // An html-only document: rendered read-only, never loaded into the
    // markdown editor and never an autosave target (pathRef stays null).
    const htmlOnly = tab.kind === "file" && isHtmlPath(tab.path);
    // A file that is not a document is never read: its tab only says so
    // (or, once it is gone, is a ghost like any other).
    const unsupported = holdsNoDocument(tab);

    let opened: LoadedDoc | null = null;
    let failed = false;
    if (unsupported) {
      failed = !(await backend.documents.exists(tab.path).catch(() => false));
    } else {
      try {
        opened = await openTabDoc(tab);
      } catch (e) {
        failed = true;
        console.error("read failed", tab.path, e);
      }
    }
    // Everything is read; from here to the editor's key the document is
    // installed in one go — unless a newer load has started meanwhile.
    if (superseded()) return;
    // A page whose note came beside it while the tab was not on screen: the
    // tab is the note's now, and loads it.
    if (opened?.note) {
      await takeNoteRef.current(tab.id, opened.note);
      return;
    }
    if (opened === null) {
      // No document: pathRef stays null so autosave can't write (or recreate)
      // the file, and nothing is watched. The editor is not rendered — the
      // pane shows the ghost state, or that the file isn't a document.
      setTabMissing(tab.id, failed);
      adoptFrontmatter("");
      baselineCapturedRef.current = false;
      pathRef.current = null;
      currentMarkdownRef.current = "";
      lastSavedRef.current = "";
      snapshotRef.current = null;
      lastDiskMdRef.current = "";
      setInitialMarkdown("");
      setDirty(false);
      setConflict(null);
      htmlPathRef.current = null;
      setHtmlContent(null);
      setHasHtml(false);
      adoptEntityMeta(emptyMeta(), false, null);
      applyDocView("md");
      await refreshWatchSet(); // nothing active to watch (a split pane may remain)
      return;
    }
    setTabMissing(tab.id, false); // the file is back (or was never gone)
    rememberView(tab.path, opened.view);

    const contents = opened.text;
    const snapshot = opened.rev;
    // The document's html rendition: the MD/HTML toggle and the watch set
    // both need it.
    const htmlPath = htmlOnly ? tab.path : tab.kind === "file" ? opened.rendition : null;
    const { meta, metaExists } = metaOf(opened.meta);
    // The frontmatter boundary: split the leading block off the top and keep
    // it in the refs. Everything below — the meta layer, the editor, the disk
    // baseline — works on the BODY alone, so prose edits can never rewrite
    // properties and property edits never touch the prose.
    const body = adoptFrontmatter(htmlOnly ? "" : contents).body;
    adoptEntityMeta(meta, metaExists, htmlOnly ? null : body);
    // The editor speaks full CriticMarkup; the disk keeps the hybrid form
    // (markers only). Expand thread bodies from the meta records here, at the
    // read boundary — see metaFile.ts.
    const full = htmlOnly ? "" : expandMarkdown(body, meta.mthreads).md;
    baselineCapturedRef.current = false;
    pathRef.current = htmlOnly ? null : tab.path;
    currentMarkdownRef.current = full;
    lastSavedRef.current = full;
    snapshotRef.current = htmlOnly ? null : snapshot;
    lastDiskMdRef.current = body;
    setInitialMarkdown(full);
    setDirty(false);
    setConflict(null);
    htmlPathRef.current = htmlPath;
    setHasHtml(htmlPath != null);
    const view: DocView =
      htmlOnly || (htmlPath != null && viewPrefsRef.current.get(tab.path) === "html")
        ? "html"
        : "md";
    applyDocView(view);
    if (view === "html" && htmlPath) {
      if (htmlOnly) {
        setHtmlContent(contents);
      } else {
        const rendition = await backend.documents.read(htmlPath).then(
          (r) => r.text,
          (e) => {
            console.error("read failed", htmlPath, e);
            return null;
          },
        );
        if (superseded()) return;
        setHtmlContent(rendition);
        if (rendition === null) applyDocView("md");
      }
    } else {
      setHtmlContent(null);
    }
    bumpEditorSeq(tab.id); // remount the focused pane's editor with the fresh content
    loadedIdRef.current = tab.id; // …and that instance is the one to listen to
    setLoadKey((k) => k + 1);

    // Watch the document set: the markdown for the edit/conflict flow, the
    // rendition so external regeneration re-renders live, the entity meta so
    // threads delivered from outside pop in — plus the
    // split pane's set. An untitled note's buffer has no other writer, so it
    // isn't watched.
    await refreshWatchSet();
  }, [
    rememberView,
    setTabMissing,
    adoptFrontmatter,
    applyDocView,
    flushSidecarWrite,
    adoptEntityMeta,
    refreshWatchSet,
    bumpEditorSeq,
  ]);

  // Re-materialize stored tab descriptors against disk: a readable file
  // keeps its tab, an unreadable one becomes a visible ghost, and an
  // untitled note comes back — titled, and unsaved — if its buffer still has
  // text in it. Shared by the startup restore and in-app workspace switches.
  const rebuildTabs = useCallback(async (stored: StoredTab[]): Promise<Tab[]> => {
    const out: Tab[] = [];
    for (const { id, kind, path } of stored) {
      if (kind === "untitled") {
        const note = await restoreUntitled(id, path);
        if (note) out.push(note);
        continue;
      }
      const readable = holdsNoDocument({ kind, path })
        ? await backend.documents.exists(path).catch(() => false)
        : await backend.documents.read(path).then(
            () => true,
            () => false,
          );
      out.push({ id, kind, path, missing: readable ? undefined : true });
    }
    return out;
  }, []);

  // Reset to the "no document open" state (welcome screen). Clears the per-doc
  // refs so autosave is a no-op and unmounts the editor.
  const clearActiveDoc = useCallback(async () => {
    const ticket = ++loadTicketRef.current;
    loadedIdRef.current = null;
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    await flushSidecarWrite();
    if (ticket !== loadTicketRef.current) return; // a document started loading meanwhile
    pathRef.current = null;
    currentMarkdownRef.current = "";
    lastSavedRef.current = "";
    snapshotRef.current = null;
    lastDiskMdRef.current = "";
    adoptFrontmatter("");
    baselineCapturedRef.current = false;
    setInitialMarkdown("");
    setDirty(false);
    setConflict(null);
    htmlPathRef.current = null;
    setHtmlContent(null);
    setHasHtml(false);
    adoptEntityMeta(emptyMeta(), false, null);
    applyDocView("md");
    await refreshWatchSet(); // drops the active set; keeps a split pane's watch alive
  }, [adoptFrontmatter, applyDocView, flushSidecarWrite, adoptEntityMeta, refreshWatchSet]);

  const switchTab = useCallback(
    async (id: string) => {
      if (id === activeIdRef.current) return;
      const s = splitRef.current;
      // The tab is already open in the split pane: reveal = move focus there
      // (never load the same document into both panes).
      if (s && s.tabId === id && s.doc) {
        await swapFocusRef.current();
        return;
      }
      const target = tabsRef.current.find((t) => t.id === id);
      if (!target) return;
      captureActiveScroll(); // remember where the outgoing doc was scrolled
      flushPendingAutosave(); // persist the outgoing doc before switching
      // A same-document split whose focused side is moving on: the other
      // pane stays behind showing the outgoing document — give it its own
      // record.
      materializeSameDocSplit();
      activeIdRef.current = id;
      setActiveId(id);
      writeStoredSession(tabsRef.current, id);
      await loadActiveContent(target);
    },
    [captureActiveScroll, flushPendingAutosave, loadActiveContent, materializeSameDocSplit],
  );

  /* ---------- Sheets: opening, showing, closing ---------- */

  // The sheet the focused pane shows in its note's place, as the last
  // render had it: null on the note, and while the pane is on the note's
  // page or an old version.
  const frontSheetRef = useRef<string | null>(null);
  // The editor to bring its selection into view once its pane is back on
  // its note: one left for the table its sheet showed.
  const revealKeyRef = useRef<string | null>(null);
  // selectDocView is further down; reached through a ref (as swapFocus is).
  const selectDocViewRef = useRef<(v: DocView) => Promise<void>>(() => Promise.resolve());

  const editorOfKey = useCallback(
    (noteKey: string): EditorHandle | null =>
      noteKey === activeIdRef.current
        ? editorRef.current
        : noteKey === tabOfKey(noteKey)
          ? companionEditorRef.current
          : mirrorEditorRef.current,
    [],
  );

  // The editor known by `noteKey` shows `sheetId`, or its note again. Where
  // its pane is scrolled to is kept first, for what it shows now; where the
  // view coming was left is put back once it is drawn (the layout effect on
  // what the panes show, further down).
  const showSheetAt = useCallback(
    (noteKey: string, sheetId: string | null) => {
      if ((sheetShownRef.current[noteKey] ?? null) === sheetId) return;
      const s = splitRef.current;
      // A pane on the note's page is not scrolled as its note or sheet is.
      const onMarkdown = noteKey === activeIdRef.current ? docViewRef.current === "md" : s?.view === "md";
      const wrap = onMarkdown ? wrapOfKey(noteKey) : null;
      if (wrap) keepScroll(noteKey, wrap);
      adoptSheetShown(withShown(sheetShownRef.current, noteKey, sheetId));
    },
    [wrapOfKey, keepScroll, adoptSheetShown],
  );

  // A table asked for as a sheet, from the editor known by `noteKey`: the
  // sheet already open on it, or a new one, shown where it was asked for.
  const openSheet = useCallback(
    (noteKey: string, table: SheetTable, heading: string) => {
      const tabId = tabOfKey(noteKey);
      const have = sheetsRef.current.find(
        (sheet) => sheet.tabId === tabId && sheet.table.signature === table.signature && sheet.table.nth === table.nth,
      );
      const sheet: Sheet = have ?? { id: uuid(), tabId, table, heading, found: true, rows: 0, columns: 0 };
      if (!have) adoptSheets([...sheetsRef.current, sheet]);
      showSheetAt(noteKey, sheet.id);
    },
    [adoptSheets, showSheetAt],
  );

  // From a sheet back to its note. `toTable`: to the table, on the cells
  // selected in the sheet; otherwise to where the note was left.
  const leaveSheet = useCallback(
    (noteKey: string, toTable: boolean) => {
      if (toTable) {
        editorOfKey(noteKey)?.returnToTable();
        revealKeyRef.current = noteKey;
      }
      showSheetAt(noteKey, null);
    },
    [editorOfKey, showSheetAt],
  );

  // A sheet's tab, clicked or reached by a key: its note comes to the
  // front, showing it. A sheet is the note's markdown, so the pane leaves
  // the note's page and any old version for it.
  const switchToSheet = useCallback(
    async (sheetId: string) => {
      const sheet = sheetsRef.current.find((o) => o.id === sheetId);
      if (!sheet) return;
      showSheetAt(sheet.tabId, sheet.id);
      if (sheet.tabId !== activeIdRef.current) await switchTab(sheet.tabId);
      if (activeIdRef.current !== sheet.tabId) return;
      setVersionPreview(null);
      if (docViewRef.current === "html") await selectDocViewRef.current("md");
    },
    [showSheetAt, switchTab],
  );

  // A note's own tab: the note comes to the front, as itself.
  const switchToNote = useCallback(
    async (tabId: string) => {
      showSheetAt(tabId, null);
      await switchTab(tabId);
    },
    [showSheetAt, switchTab],
  );

  // A sheet's tab closes as any tab does. Editors that showed it show their
  // note again, where it was left.
  const closeSheet = useCallback(
    (sheetId: string) => {
      if (!sheetsRef.current.some((sheet) => sheet.id === sheetId)) return;
      adoptSheets(sheetsRef.current.filter((sheet) => sheet.id !== sheetId));
      for (const key of [...sheetScrollsRef.current.keys()]) {
        if (key.endsWith(`sheet:${sheetId}`)) sheetScrollsRef.current.delete(key);
      }
    },
    [adoptSheets],
  );

  // What an editor says became of its note's sheets (tableSheet.ts). The
  // summary of its selected cells is its own bar's. A note's second view
  // shows the note as last saved: what the note's own editor says of the
  // tables is what stands.
  const onSheetReport = useCallback(
    (noteKey: string, report: SheetReport) => {
      setSheetSummary(noteKey, report.summary);
      if (noteKey !== tabOfKey(noteKey)) return;
      const next = withFacts(sheetsRef.current, report.sheets);
      if (next !== sheetsRef.current) adoptSheets(next);
    },
    [adoptSheets],
  );

  const toggleSheetWrap = useCallback(() => {
    setSheetWrap((wrap) => {
      writeStoredSheetWrap(!wrap);
      return !wrap;
    });
  }, []);

  // Ctrl+Tab / Ctrl+Shift+Tab: cycle to the next/previous tab in this window,
  // wrapping around (linear tab-bar order: each note, then its sheets).
  // No-op with fewer than two tabs.
  const cycleTab = useCallback(
    (dir: 1 | -1) => {
      const list = tabsRef.current.flatMap((t) => [
        { tabId: t.id, sheetId: null as string | null },
        ...sheetsRef.current.filter((sheet) => sheet.tabId === t.id).map((sheet) => ({ tabId: t.id, sheetId: sheet.id })),
      ]);
      if (list.length < 2) return;
      const idx = list.findIndex((o) => o.tabId === activeIdRef.current && o.sheetId === frontSheetRef.current);
      const start = idx < 0 ? 0 : idx;
      const next = list[(start + dir + list.length) % list.length];
      if (next.sheetId) void switchToSheet(next.sheetId);
      else void switchToNote(next.tabId);
    },
    [switchToSheet, switchToNote],
  );

  // Drag-to-reorder from the tab bar: adopt the new order (same tabs, same
  // active doc — nothing to load or flush) and persist it.
  const reorderTabs = useCallback((nextOrder: Tab[]) => {
    tabsRef.current = nextOrder;
    setTabs(nextOrder);
    writeStoredSession(nextOrder, activeIdRef.current);
  }, []);

  // Append a freshly-built tab and make it active.
  const appendAndActivate = useCallback(
    async (tab: Tab, after?: string) => {
      captureActiveScroll(); // remember where the outgoing doc was scrolled
      flushPendingAutosave(); // persist the outgoing doc before switching
      // Same-document split: the other pane keeps the outgoing document —
      // give it its own record (see switchTab).
      materializeSameDocSplit();
      // Placed after `after` when it is given (a note opened from a board),
      // else at the end.
      const at = after === undefined ? -1 : tabsRef.current.findIndex((t) => t.id === after);
      const nextTabs =
        at < 0 ? [...tabsRef.current, tab] : [...tabsRef.current.slice(0, at + 1), tab, ...tabsRef.current.slice(at + 1)];
      tabsRef.current = nextTabs;
      activeIdRef.current = tab.id;
      setTabs(nextTabs);
      setActiveId(tab.id);
      writeStoredSession(nextTabs, tab.id);
      await loadActiveContent(tab);
    },
    [captureActiveScroll, flushPendingAutosave, loadActiveContent, materializeSameDocSplit],
  );

  // The path a file's tab goes by. An html file whose markdown sibling
  // exists is a rendition of THAT document — the pair is one tab keyed on
  // the markdown path, starting on the view the user actually asked for.
  const tabPathOf = useCallback(async (p: string): Promise<string> => {
    if (!isHtmlPath(p)) return p;
    const md = mdSiblingOf(p);
    if (!(await backend.documents.exists(md).catch(() => false))) return p;
    viewPrefsRef.current.set(md, "html");
    return md;
  }, []);

  // Open a file in a tab (dedupe by path): from the picker, the sidebar, a
  // link in an untitled note, the CLI.
  const openTab = useCallback(
    async (path: string) => {
      const p = await tabPathOf(path);
      const existing = tabsRef.current.find((t) => t.path === p);
      if (existing) {
        // The note was asked for, not a table of it open as a sheet.
        showSheetAt(existing.id, null);
        if (existing.id === activeIdRef.current) {
          // Re-opening the already-active tab is a no-op — unless it's a ghost,
          // where it doubles as "the file might be back, try reading again".
          if (existing.missing) await loadActiveContent(existing);
        } else {
          await switchTab(existing.id);
        }
        return;
      }
      await appendAndActivate({ id: uuid(), kind: "file", path: p });
    },
    [tabPathOf, switchTab, appendAndActivate, loadActiveContent, showSheetAt],
  );

  // ⌘N: a new untitled note, in a new tab. Nothing is written for it until
  // something is typed into it. An untitled note that is still empty IS a new
  // note, so asking for another while on one changes nothing.
  const newUntitled = useCallback(async () => {
    if (!backend.untitled) return;
    catchUpWithEditor();
    const active = tabsRef.current.find((t) => t.id === activeIdRef.current);
    if (active?.kind === "untitled" && !active.title && !noteHasText(currentMarkdownRef.current)) return;
    const id = uuid();
    const path = untitledPathFor(id);
    await appendAndActivate({ id, kind: "untitled", path, title: "", unsaved: false });
    // A new note starts at its title, as a new document does.
    setTitleFocus(path);
  }, [catchUpWithEditor, appendAndActivate]);

  const selectSidebarEntries = useCallback((sels: SidebarSelection[]) => {
    sidebarSelectionRef.current = sels;
    setSidebarSelection(sels);
  }, []);

  // Opens from outside the app (`doklin open`, Finder, a link in a browser's
  // address, a banner chosen) that the backend placed in this window: a file
  // as its tab, a folder of this workspace shown in the sidebar, the
  // Notifications list, or one notification. Taken once the window is
  // ready and again each time something arrives. One that cannot be shown is
  // said in the backend's own sentence.
  const [revealRequest, setRevealRequest] = useState<{ path: string; kind: "file" | "dir" | "board" } | null>(null);
  const clearRevealRequest = useCallback(() => setRevealRequest(null), []);
  const openTabRef = useRef(openTab);
  useEffect(() => {
    openTabRef.current = openTab;
  }, [openTab]);
  // A notification chosen — its row in the list, the toast that said it, or
  // the device's own banner (a `notification` show): what it is about opens
  // as a link to it would, a document in its tab and a shared folder shown
  // in the tree, and it is read from then on. The iPhone opens one the same
  // way (`Shell.open(_:in:on:toaster:)`, ios/Doklin/NotificationsView.swift:
  // change both).
  const openNotification = useCallback(
    (item: CloudNotification) => {
      const root = sessionWorkspaceRoot;
      if (!root) return;
      if (!item.read) void backend.cloud.notificationsRead(root, [item.id]).catch(() => {});
      // A private library left with nobody is nowhere to open: it is in
      // Library's list of what was deleted, where the superadmin takes it
      // over. The iPhone leads there too (`Shell.open`,
      // ios/Doklin/NotificationsView.swift) — change both.
      if (item.kind === "unowned" && mayOn(cloudForRootRef.current, "libraries.recover")) {
        setSidebarOpen(true);
        setDeletedFor(null);
        setSidebarMode("deleted");
        setUnownedToken((t) => t + 1);
        return;
      }
      // An integration that stopped: its page in the Cloud window, which says
      // why and has what puts it right. The iPhone leads to the same page
      // (`Shell.open`) — change both.
      if (item.kind === "integration") {
        const service = integrationBy(item.actor);
        setCloudIntegration(service && integrationPage(service.id));
        setCloudPage("integrations");
        return;
      }
      // An agent of theirs that is no longer called: its webhook's page.
      if (item.kind === "webhook") {
        openWebhook({ id: item.actor, name: item.by });
        return;
      }
      // A mention in a comment on a Drive file, or a person tag of one: the
      // Drive in the documents' place, the file in its viewer — a mention's
      // with its Comments showing, a tag's with its Details. A Drive share:
      // a shared file in the viewer, a shared folder shown. A file that is
      // gone says so there. The iPhone opens one the same way
      // (`Shell.open`, ios/Doklin/NotificationsView.swift) — change both.
      if (item.drive) {
        if (backend.drive === undefined) return;
        setMainMode("drive");
        const { space, file } = item.drive;
        if (file !== null) driveStore.openTold(space, file, item.kind === "mention" ? "comments" : item.kind === "tagged" ? "details" : null);
        else driveStore.show(root, { at: "folder", space, folder: "" });
        return;
      }
      if (item.path === null) {
        pushToast("info", notificationNotHere(item, backend.device));
        return;
      }
      const at = `${root}/${item.path}`;
      if (item.dir) {
        setSidebarOpen(true);
        setSidebarMode("files");
        selectSidebarEntries([{ path: at, kind: "dir" }]);
        setRevealRequest({ path: at, kind: "dir" });
      } else {
        void openTabRef.current(at);
      }
    },
    [pushToast, selectSidebarEntries, setMainMode, openWebhook],
  );
  // A followed link's page that isn't on this device yet (a `link` show,
  // src-tauri/src/links.rs): a notice says it is on its way while sync
  // brings it, and it opens by itself once it is here, or the notice says
  // why it never came. Dismissed, it is no longer waited for. The iPhone
  // holds its place the same way (`ArrivingView`,
  // ios/Doklin/WorkspaceView.swift).
  const awaitPage = useCallback(
    async (url: string) => {
      const domain = cloudForRootRef.current?.domain;
      const id = pushToast(
        "busy",
        `Getting that document${domain ? ` from ${domain}` : ""}. It opens here as soon as it reaches this ${backend.device}.`,
      );
      awaitedRef.current.add(id);
      let page: string | null = null;
      let why = "";
      try {
        page = await backend.cloud.awaitPage(url);
      } catch (e) {
        why = errText(e);
      }
      if (!awaitedRef.current.delete(id)) return;
      dismissToast(id);
      if (page !== null) await openTabRef.current(page);
      else pushToast("warn", why);
    },
    [pushToast, dismissToast],
  );
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const outside = backend.shows;
    if (!outside) return;
    const take = async () => {
      const shows = await outside.take().catch((e) => {
        pushToast("warn", errText(e));
        return [];
      });
      for (const show of shows) {
        if (!live) return;
        if (show.kind === "folder") {
          setSidebarOpen(true);
          setSidebarMode("files");
          selectSidebarEntries([{ path: show.path, kind: "dir" }]);
          setRevealRequest({ path: show.path, kind: "dir" });
        } else if (show.kind === "notifications") {
          setSidebarOpen(true);
          setSidebarMode("notifications");
        } else if (show.kind === "notification") {
          openNotification(show.item);
        } else if (show.kind === "link") {
          // A Drive file's link names no page: it opens in the Drive.
          const drive = driveTargetOf(show.url);
          if (drive) openDriveLink(drive, "viewer");
          else void awaitPage(show.url);
        } else {
          await openTabRef.current(show.path);
        }
      }
    };
    void take();
    const un = outside.onArrive(() => void take());
    return () => {
      live = false;
      un();
    };
  }, [ready, selectSidebarEntries, pushToast, openNotification, awaitPage, openDriveLink]);

  // Something new while this workspace's window is in front: a toast for
  // each, or one line for many, that leaves on its own. The list keeps it.
  // (With no window in front the device's own banner says it instead.)
  useEffect(
    () =>
      backend.cloud.onNotified((e) => {
        if (!e.front || e.root !== sessionWorkspaceRoot) return;
        if (e.items.length > NOTIFIED_EACH) {
          pushNews(newNotifications(e.items.length), {
            label: "Show",
            run: () => {
              setSidebarOpen(true);
              setSidebarMode("notifications");
            },
          });
          return;
        }
        // Oldest first, so the newest is the one on top.
        for (const item of [...e.items].reverse()) {
          pushNews(item.text, { label: "Open", run: () => openNotification(item) });
        }
      }),
    [pushNews, openNotification],
  );
  // *Show banners* (Settings): the device's, so every window of the app
  // reads it again when it comes forward.
  const [banners, setBanners] = useState(true);
  useEffect(() => {
    const read = () =>
      void backend.cloud
        .banners()
        .then(setBanners)
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  const toggleBanners = useCallback(() => {
    const on = !banners;
    setBanners(on);
    backend.cloud.setBanners(on).catch((e) => {
      setBanners(!on);
      pushToast("error", errText(e));
    });
  }, [banners, pushToast]);

  const setWorkspace = useCallback((root: string) => {
    sessionWorkspaceRoot = root;
    setWorkspaceRoot(root);
    setSidebarOpen(true);
    selectSidebarEntries([]); // a selection from the previous workspace is meaningless
    writeStoredSession(tabsRef.current, activeIdRef.current); // the root is part of the session
  }, [selectSidebarEntries]);

  // Switch this window to a different workspace folder (File ▸ Open Folder,
  // the sidebar). Because tabs are keyed by folder, we persist the
  // outgoing folder's tabs under its own key, then load and install the incoming
  // folder's — the same directory-scoped model a `doklin <dir>` launch uses.
  // Document content lives on disk and autosaves, so swapping the tab set never
  // loses edits. Untitled notes are the exception to "keyed by folder": a note
  // with no file belongs to the window, not to a folder, so it stays open
  // across the switch rather than vanishing into the outgoing folder's tabs.
  const openWorkspace = useCallback(
    async (root: string) => {
      if (root === sessionWorkspaceRoot) {
        setWorkspace(root); // already here — just resurface the sidebar
        return;
      }
      flushPendingAutosave(); // land the outgoing doc before we swap tabs
      captureActiveScroll();
      // Persist the outgoing workspace under its own key before switching, so
      // returning to it later restores exactly these tabs (split included —
      // the module mirror still holds the outgoing one). Its untitled notes
      // are not among them: they stay with the window.
      writeStoredSession(
        tabsRef.current.filter((t) => !isUntitled(t)),
        activeIdRef.current,
      );
      // From here session writes target the incoming folder. Drop the split
      // WITHOUT persisting (tabsRef still holds the outgoing tabs; a write
      // now would stamp them into the incoming key).
      splitRef.current = null;
      setSplit(null);
      sessionSplit = null;
      const session = readStoredSession(root);
      sessionWorkspaceRoot = root;
      // The incoming folder's own tabs, then the notes that stayed. (A stored
      // session read here never brings untitled notes of its own: any it
      // names are either among the ones staying or long gone.) The notes are
      // taken from the tabs as they stand once the folder's have been read —
      // one of them may have been typed in meanwhile.
      const incoming = await rebuildTabs(session.tabs.filter((t) => t.kind !== "untitled"));
      const staying = tabsRef.current.filter(isUntitled);
      const stayingActive = staying.find((t) => t.id === activeIdRef.current)?.id ?? null;
      const restored = [...incoming, ...staying];
      // A note being written stays in front; otherwise the folder comes back
      // on the tab it was left on.
      const activeId =
        restored.length === 0
          ? null
          : stayingActive ??
            (session.activeId && restored.some((t) => t.id === session.activeId)
              ? session.activeId
              : restored[restored.length - 1].id);
      tabsRef.current = restored;
      activeIdRef.current = activeId;
      setTabs(restored);
      setActiveId(activeId);
      setWorkspace(root); // adopt root, open sidebar, persist session
      const active = restored.find((t) => t.id === activeId);
      if (active) await loadActiveContent(active);
      else await clearActiveDoc(); // incoming folder has no tabs → welcome screen
      // Reinstate the incoming folder's split, if its tabs survived.
      const sp = session.split ?? null;
      if (sp && restored.some((t) => t.id === sp.tabId)) {
        if (sp.tabId === activeId) {
          await splitSameDocRef.current(sp.side, sp.view);
        } else {
          await openInPaneRef.current(sp.tabId, sp.side, sp.view);
        }
      }
    },
    [
      flushPendingAutosave,
      captureActiveScroll,
      rebuildTabs,
      setWorkspace,
      loadActiveContent,
      clearActiveDoc,
    ],
  );

  const openFolderPicker = useCallback(async () => {
    try {
      const chosen = await backend.localFiles?.pickFolder();
      if (chosen) await openWorkspace(chosen);
    } catch (e) {
      console.error("open folder failed", e);
    }
  }, [openWorkspace]);

  const openFilePicker = useCallback(async () => {
    try {
      const chosen = await backend.localFiles?.pickDocument();
      if (chosen) await openTab(chosen);
    } catch (e) {
      console.error("open file failed", e);
    }
  }, [openTab]);

  // Open in a NEW window (⌘⌥O / ⌘⌥⇧O). The backend focuses an existing window
  // already showing the path, or spawns a fresh one — so the same file/folder is
  // never opened twice.
  const openFileInNewWindow = useCallback(async () => {
    if (!backend.windows) return;
    try {
      const chosen = await backend.localFiles?.pickDocument();
      if (chosen) await backend.windows.openInNew({ file: chosen });
    } catch (e) {
      console.error("open file in new window failed", e);
    }
  }, []);

  const openFolderInNewWindow = useCallback(async () => {
    if (!backend.windows) return;
    try {
      const chosen = await backend.localFiles?.pickFolder();
      if (chosen) await backend.windows.openInNew({ folder: chosen });
    } catch (e) {
      console.error("open folder in new window failed", e);
    }
  }, []);

  // Copy the document verbatim — CriticMarkup markers and comments intact (the
  // "full" working format for collaborators using the same tool). Plain ⌘C, by
  // contrast, always copies clean (markers stripped) via the editor's copy hook.
  const copyWithComments = useCallback(async () => {
    try {
      // The editor's records line is the app's, never a clipboard's.
      await navigator.clipboard.writeText(splitLinkRecords(currentMarkdownRef.current).md);
    } catch (e) {
      console.error("copy with comments failed", e);
    }
  }, []);

  const revealInFinder = useCallback(async (target: string) => {
    try {
      await backend.localFiles?.reveal(target);
    } catch (e) {
      console.error("reveal failed", e);
    }
  }, []);

  const openExternal = useCallback((url: string) => {
    void backend.openExternal(url).catch((e) => console.error("open external failed", e));
  }, []);

  // *Copy link* on a file: the link that opens it in Doklin, and who that is
  // for. A file made a moment ago is synced first, so this can take a beat.
  // The clipboard write starts inside the click, handed the link still on its
  // way: WebKit refuses a write that starts only once the link is back ("The
  // request is not allowed by the user agent…"), as the click no longer
  // counts by then. Nothing may be awaited before `clipboard.write`.
  const copyPageLink = useCallback(
    async (path: string) => {
      const link = backend.cloud.link(path);
      const written = navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": link.then((l) => new Blob([l.url], { type: "text/plain" })),
        }),
      ]);
      try {
        // A refused link refuses the write too, but only after it, so the
        // toast gives the link's own reason.
        const [{ who }] = await Promise.all([link, written]);
        pushToast("done", `Link copied. ${who}`);
      } catch (e) {
        pushToast("error", `Couldn't copy a link to ${basename(path)}: ${errText(e)}.`);
      }
    },
    [pushToast],
  );

  // *Copy path*: what an agent's `doklin` names it by (`agentPath`), worked
  // out in the sidebar with nothing to wait for — so the write starts inside
  // the click.
  const copyAgentPath = useCallback(
    (path: string) => {
      navigator.clipboard.writeText(path).then(
        () => pushToast("done", `Path copied: ${path}`),
        (e) => pushToast("error", `Couldn't copy the path: ${errText(e)}.`),
      );
    },
    [pushToast],
  );

  // A prompt for an agent to make, change or fix a note's custom view
  // (viewWords.ts), copied inside the click that asked for it.
  const copyViewPrompt = useCallback(
    (prompt: string) => {
      navigator.clipboard.writeText(prompt).then(
        () => pushToast("done", viewWords.PROMPT_COPIED),
        (e) => pushToast("error", viewWords.promptNotCopied(errText(e))),
      );
    },
    [pushToast],
  );

  // *Remove the view…*: asked first; the note stays as it is and shows
  // plain everywhere.
  const removeNoteView = useCallback(
    async (path: string) => {
      const yes = await askUser({
        title: viewWords.REMOVE_VIEW_TITLE,
        body: viewWords.removeViewBody(backend.localFiles != null),
        confirm: viewWords.REMOVE_VIEW_CONFIRM,
      });
      if (!yes) return;
      try {
        await backend.documents.removeView(path);
        rememberView(path, null);
        pushToast("done", viewWords.VIEW_REMOVED);
      } catch (e) {
        pushToast("error", viewWords.viewNotRemoved(errText(e)));
      }
    },
    [askUser, rememberView, pushToast],
  );

  // Settings → *Copy instructions for agents*: the few lines an agent saves
  // into the file it reads every session (cloudPrompts.ts).
  const copyAgentInstructions = useCallback(() => {
    navigator.clipboard.writeText(AGENT_INSTRUCTIONS).then(
      () => pushToast("done", "Instructions copied. Paste them into your agent’s chat, and it keeps Doklin in mind from then on."),
      (e) => pushToast("error", `Couldn't copy the instructions: ${errText(e)}.`),
    );
  }, [pushToast]);

  /* ---------- Following links ----------
     A link to a document clicked in a pane (linkOpen.ts says which clicks
     are one; an html document's come through its bridge) goes there in that
     pane's own tab, as a browser goes to a page; ⌘-click opens it in a new
     tab beside it instead, and nothing here moves. A web address goes to
     the browser or mail client, and a link that leads nowhere does nothing
     rather than guess. Each tab keeps the documents it showed (`Steps`,
     tabs.ts) for Back and Forward. One tab per file still holds: a document
     already open in another tab brings that tab forward, taking the way back
     here with it, so its Back returns to where the link was clicked. */

  // Navigations run one after another, each from where the last one left
  // its tab.
  const steppingRef = useRef<Promise<void>>(Promise.resolve());
  const inTurn = useCallback((run: () => Promise<void>) => {
    steppingRef.current = steppingRef.current.then(run).catch((e) => console.error("following a link failed", e));
  }, []);

  const replaceTab = useCallback((next: Tab) => {
    const list = tabsRef.current.map((t) => (t.id === next.id ? next : t));
    tabsRef.current = list;
    setTabs(list);
    writeStoredSession(list, activeIdRef.current);
  }, []);

  // A same-document split whose `clicked` pane goes somewhere else in its
  // tab: the other pane keeps the document, in a tab of its own beside this
  // one. The tab is leaving the file, so the file still has one tab.
  const splitOffSameDoc = useCallback(
    (clicked: PaneSide) => {
      const s = splitRef.current;
      const id = activeIdRef.current;
      const at = tabsRef.current.findIndex((t) => t.id === id);
      const tab = tabsRef.current[at];
      if (!s || s.doc || s.tabId !== id || !tab) return;
      const stays = otherSide(clicked);
      const view = stays === s.side ? s.view : docViewRef.current;
      const kept: DocTab = { id: uuid(), kind: "file", path: tab.path };
      // The note's sheets go where the note goes, and the pane that keeps
      // it goes on showing what it showed.
      const staysOn = view === "md" ? (sheetShownRef.current[stays === s.side ? mirrorKey(tab.id) : tab.id] ?? null) : null;
      adoptSheets(sheetsRef.current.map((sheet) => (sheet.tabId === tab.id ? { ...sheet, tabId: kept.id } : sheet)));
      adoptSheetShown(withShown(sheetShownRef.current, kept.id, staysOn));
      const wrap = wrapElsRef.current[stays];
      if (wrap && view === "md") keepScroll(kept.id, wrap);
      const list = [...tabsRef.current.slice(0, at + 1), kept, ...tabsRef.current.slice(at + 1)];
      tabsRef.current = list;
      setTabs(list);
      setSplitState({ side: stays, tabId: kept.id, view, doc: stashActiveDoc() });
      companionMdRef.current = {
        md: currentMarkdownRef.current,
        baseline: lastSavedRef.current,
        baselined: true,
      };
    },
    [setSplitState, stashActiveDoc, adoptSheets, adoptSheetShown, keepScroll],
  );

  // Take the active tab to `to`, in the pane on the `clicked` side: a link
  // followed, or a step Back or Forward. Answers whether it went.
  const goTo = useCallback(
    async (to: Step, how: "follow" | "back" | "forward", clicked: PaneSide): Promise<boolean> => {
      const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (!tab || tab.kind !== "file" || (how === "follow" && to.path === tab.path)) return false;
      captureActiveScroll();
      const here: Step = { path: tab.path, place: scrollPositionsRef.current.get(tab.id) ?? START };
      const { back, forward } = tab.steps ?? NO_STEPS;
      // This tab's steps, less the one being taken.
      const left: Steps =
        how === "back"
          ? { back: back.slice(0, -1), forward }
          : how === "forward"
            ? { back, forward: forward.slice(0, -1) }
            : { back, forward };
      const holder = tabsRef.current.find(
        (t): t is DocTab => t.id !== tab.id && t.kind === "file" && t.path === to.path,
      );
      if (holder) {
        if (how !== "follow") replaceTab({ ...tab, steps: left });
        const theirs = holder.steps ?? NO_STEPS;
        replaceTab({
          ...holder,
          steps:
            how === "back"
              ? { back: theirs.back, forward: stepOnto(theirs.forward, here) }
              : { back: stepOnto(theirs.back, here), forward: theirs.forward },
        });
        await switchTab(holder.id);
        return true;
      }
      const steps: Steps =
        how === "back"
          ? { back: left.back, forward: stepOnto(left.forward, here) }
          : { back: stepOnto(left.back, here), forward: how === "follow" ? [] : left.forward };
      flushPendingAutosave(); // the note being left lands first
      splitOffSameDoc(clicked);
      // The tab is another note's now: sheets still on it were the old one's.
      if (sheetsRef.current.some((sheet) => sheet.tabId === tab.id)) {
        adoptSheets(sheetsRef.current.filter((sheet) => sheet.tabId !== tab.id));
      }
      const next: DocTab = { id: tab.id, kind: "file", path: to.path, steps };
      replaceTab(next);
      scrollPositionsRef.current.set(tab.id, to.place);
      await loadActiveContent(next);
      return true;
    },
    [captureActiveScroll, replaceTab, switchTab, flushPendingAutosave, splitOffSameDoc, loadActiveContent, adoptSheets],
  );

  // ⌘-click: the document in a new tab beside the one the link is in, and
  // nothing here moves. Several in a row line up after each other, as a
  // browser's do. One that has a tab already keeps it.
  const besideRef = useRef<{ from: string; last: string } | null>(null);
  // A note's tab opened from a board's, by the note's tab id: closing it
  // goes back to the board, as a browser goes back to the tab that opened
  // another.
  const openerRef = useRef<Map<string, string>>(new Map());
  const openBeside = useCallback((path: string, fromId: string | null) => {
    const list = tabsRef.current;
    if (list.some((t) => t.path === path)) return;
    const tab: DocTab = { id: uuid(), kind: "file", path };
    const prior = besideRef.current;
    const after = prior && prior.from === fromId && list.some((t) => t.id === prior.last) ? prior.last : fromId;
    const at = list.findIndex((t) => t.id === after);
    const next = at < 0 ? [...list, tab] : [...list.slice(0, at + 1), tab, ...list.slice(at + 1)];
    besideRef.current = fromId ? { from: fromId, last: tab.id } : null;
    tabsRef.current = next;
    setTabs(next);
    writeStoredSession(next, activeIdRef.current);
  }, []);

  // A document that links to a Drive file (*Used in*, DriveDetails.tsx):
  // where it is in the workspace as this window lists it, by its file's id;
  // the answer's own path until the list holds it.
  const driveUsePath = useCallback((use: DriveUse) => workspaceDocs?.byId.get(use.file)?.path ?? use.path, [workspaceDocs]);
  // Opened as a link to it is: the documents in the Drive's place and the
  // document in front, or with ⌘ (`newTab`) in a tab of its own behind.
  const openDriveUse = useCallback(
    (use: DriveUse, newTab: boolean) => {
      if (!workspaceRoot) return;
      const path = `${workspaceRoot}/${driveUsePath(use)}`;
      void (async () => {
        if (!(await backend.documents.exists(path).catch(() => false))) {
          pushToast("info", "That document isn't on this device yet. It opens once it has synced.");
          setTreeRefreshToken((t) => t + 1);
          return;
        }
        if (newTab) openBeside(await tabPathOf(path), activeIdRef.current);
        else {
          setMainMode("documents");
          await openTab(path);
        }
      })();
    },
    [workspaceRoot, driveUsePath, pushToast, openBeside, tabPathOf, openTab, setMainMode],
  );
  // A file dragged out of the Drive rested on a tab: the documents show.
  const showDocuments = useCallback(() => setMainMode("documents"), [setMainMode]);
  // A Drive file found by the workspace's search: the Drive shows it in the
  // viewer, whose Back comes here again — the side the search was made on,
  // the search's box focused.
  const foundFromRef = useRef<SidebarMode | null>(null);
  const openFound = useCallback(
    (file: DriveFound) => {
      foundFromRef.current = mainMode;
      setMainMode("drive");
      driveStore.openFound(file.space, file.id);
    },
    [mainMode, setMainMode],
  );
  const backToSearch = useCallback(() => {
    const from = foundFromRef.current;
    foundFromRef.current = null;
    if (from) setMainMode(from);
    setSidebarMode("search");
    setWsFocusToken((t) => t + 1);
  }, [setMainMode]);

  // The tab the pane on `side` shows, which a link in it is followed from:
  // read as the click lands, before anything is awaited.
  const followFrom = useCallback((side: PaneSide) => {
    const s = splitRef.current;
    const id = s && side === s.side ? s.tabId : activeIdRef.current;
    return { s, id, tab: tabsRef.current.find((t) => t.id === id) ?? null };
  }, []);
  // The document at `target`, opened as following a link to it from `from`
  // does: in that tab, or with ⌘ (`newTab`) in a new one beside it.
  const followTo = useCallback(
    async (target: string, from: ReturnType<typeof followFrom>, side: PaneSide, newTab: boolean) => {
      const path = await tabPathOf(target);
      if (newTab) {
        openBeside(path, from.id);
        return;
      }
      // An untitled note stays where it is: following in its tab would
      // close it.
      if (from.tab?.kind !== "file") {
        await openTab(path);
        return;
      }
      // The other pane of a two-document split takes the focus first (a
      // press there already began it).
      if (from.s?.doc && side === from.s.side && splitRef.current?.side === side) await swapFocusRef.current();
      if (activeIdRef.current !== from.id) return;
      if (await goTo({ path, place: START }, "follow", side)) backend.browserHistory?.took();
    },
    [tabPathOf, openBeside, openTab, goTo],
  );

  // A link clicked in the pane on `side`, with ⌘ (`newTab`) or without.
  const followLink = useCallback(
    (href: string, side: PaneSide, newTab: boolean) =>
      inTurn(async () => {
        const url = href.trim();
        const origin = followFrom(side);
        const from = origin.tab;
        let target: string | null;
        if (/^(https?:|mailto:)/i.test(url)) {
          // A link to a Drive file of this window's workspace opens in the
          // Drive, never as a page; one of another workspace goes to that
          // one's window, by the link's own page.
          const drive = driveLinks.ours(url);
          if (drive) {
            openDriveLink(drive, "viewer");
            return;
          }
          if (driveTargetOf(url)) {
            openExternal(url);
            return;
          }
          // A link to a page (*Copy link*) of this window's workspace is
          // followed here; one of another workspace goes to that one's
          // window, and the web to the browser.
          let page: string | null;
          try {
            page = await backend.cloud.follow(url);
          } catch (e) {
            pushToast("info", errText(e));
            return;
          }
          if (page === null || !workspaceRoot || !page.startsWith(`${workspaceRoot}/`)) {
            openExternal(url);
            return;
          }
          target = page;
        } else {
          target = linkTargetPath(url, from?.path ?? null);
          if (!target || !(MD_EXT_RE.test(target) || HTML_EXT_RE.test(target))) return;
          if (!(await backend.documents.exists(target).catch(() => false))) return;
        }
        await followTo(target, origin, side, newTab);
      }),
    [inTurn, pushToast, workspaceRoot, openExternal, followFrom, followTo, openDriveLink],
  );

  // The note a page's link names, in a tab of its own: what the Cloud window
  // opens, which is over the panes and in none of them.
  const openPageLink = useCallback(
    async (url: string) => {
      try {
        const page = await backend.cloud.follow(url);
        if (page !== null) await openTab(page);
      } catch (e) {
        pushToast("info", errText(e));
      }
    },
    [openTab, pushToast],
  );

  // A note picked in *Linked from* under the pane on `side` (LinkedFrom.tsx):
  // opened as a link to it is. One that is gone since the list was read is
  // not there to open: the list is read again, and no longer names it.
  const followLinker = useCallback(
    (path: string, side: PaneSide, newTab: boolean) =>
      inTurn(async () => {
        const origin = followFrom(side);
        if (!(await backend.documents.exists(path).catch(() => false))) {
          setTreeRefreshToken((t) => t + 1);
          return;
        }
        await followTo(path, origin, side, newTab);
      }),
    [inTurn, followFrom, followTo],
  );

  // A link in the pane on `side`, as its note or one of its comments says
  // it. One whose file can't be opened here is never followed by its path,
  // which may be another's file.
  const openLink = useCallback(
    (href: string, side: PaneSide, link: { closed: boolean; newTab: boolean }) => {
      if (link.closed) {
        const workspace = cloudForRoot?.name ?? "this workspace";
        pushToast("info", `That page isn't one you can open in ${workspace}: it may have been deleted, or moved where you can't see it.`);
        return;
      }
      void followLink(href, side, link.newTab);
    },
    [followLink, pushToast, cloudForRoot],
  );

  // One step Back (-1) or Forward (1) for the active tab.
  const stepActive = useCallback(
    (by: -1 | 1) =>
      inTurn(async () => {
        const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
        if (tab?.kind !== "file") return;
        const list = (by < 0 ? tab.steps?.back : tab.steps?.forward) ?? [];
        const to = list[list.length - 1];
        if (to) await goTo(to, by < 0 ? "back" : "forward", focusedSideOf(splitRef.current));
      }),
    [inTurn, goTo],
  );

  // Back and Forward as the person asks for them: ⌘[ ⌘], the arrows at the
  // left of the tab bar. In a browser they go through its history while it
  // has an entry of the app's that way, and the step comes back through
  // `onStep`, so the browser's own Back and the app's stay one.
  const goStep = useCallback(
    (by: -1 | 1) => {
      const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (!(by < 0 ? tab?.steps?.back : tab?.steps?.forward)?.length) return;
      if (backend.browserHistory?.go(by)) return;
      stepActive(by);
    },
    [stepActive],
  );
  useEffect(() => backend.browserHistory?.onStep(stepActive), [stepActive]);

  const reloadFromDisk = useCallback(async () => {
    const target = pathRef.current;
    if (!target) return;
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    // The reload remounts the editor; re-capture first so the reader stays at
    // the same place in the externally-changed document instead of jumping up.
    captureActiveScroll();
    try {
      const result = await backend.documents.read(target);
      // What is stored is hybrid markdown; refresh the meta alongside it and
      // hand the editor the expanded form (same boundary as the first load).
      const body = adoptFrontmatter(result.text).body;
      const meta = await loadEntityMeta(target, body);
      const full = expandMarkdown(body, meta.mthreads).md;
      baselineCapturedRef.current = false;
      setInitialMarkdown(full);
      currentMarkdownRef.current = full;
      lastSavedRef.current = full;
      snapshotRef.current = result.rev;
      lastDiskMdRef.current = body;
      setDirty(false);
      setConflict(null);
      if (activeIdRef.current) bumpEditorSeq(activeIdRef.current);
      setLoadKey((k) => k + 1);
      // A same-document mirror shows the same file — follow the reload.
      {
        const s = splitRef.current;
        if (s && !s.doc && s.tabId === activeIdRef.current && s.view === "md") {
          refreshMirror(full);
        }
      }
    } catch (e) {
      console.error("reload failed", e);
    }
  }, [
    captureActiveScroll,
    bumpEditorSeq,
    refreshMirror,
    loadEntityMeta,
    adoptFrontmatter,
  ]);

  /* ---------- Info ---------- */

  // A document's *Info…*: when it was made and last edited, and by whom, as
  // this device holds its workspace's lists. Only where the workspace syncs.
  const [infoFor, setInfoFor] = useState<{ path: string; facts: DocFacts | null } | null>(null);
  const openInfo = useCallback(
    async (path: string) => {
      if (!workspaceRoot) return;
      try {
        setInfoFor({ path, facts: await backend.documents.facts(workspaceRoot, path) });
      } catch (e) {
        pushToast("error", e instanceof Error ? e.message : String(e));
      }
    },
    [workspaceRoot, pushToast],
  );
  const onInfo = syncsHere ? (path: string) => void openInfo(path) : undefined;

  /* ---------- Version history ---------- */

  // The rail, for a file reached from the line over the document that says
  // who edited it last, the sidebar, a tab or ⌥⇧⌘H. It always opens on the
  // list: a rail is somewhere to look, not a jump to a version.
  const openHistory = useCallback(
    async (path: string) => {
      if (!backend.history?.keeps(path)) return;
      setVersionPreview(null);
      // A version shows in the document area, so the document has to be the
      // one standing in it: opening history for a file in the tree opens the
      // file too.
      if (historyTargetRef.current !== path) await openTab(path);
      setHistoryFor(path);
      setHistoryToken((t) => t + 1);
    },
    [openTab],
  );

  const closeHistory = useCallback(() => {
    setHistoryFor(null);
    setVersionPreview(null);
  }, []);

  // A toggle for the file that is open.
  const toggleHistory = useCallback(() => {
    if (historyForRef.current) {
      closeHistory();
      return;
    }
    const target = historyTargetRef.current;
    if (target) void openHistory(target);
  }, [closeHistory, openHistory]);

  // Choosing a version shows it where the document is; choosing the one
  // that is the document now puts it away. What was typed is saved FIRST: a
  // version is held to the document as it is, and a restore promises to
  // bring that back.
  const previewVersion = useCallback(
    async (version: FileVersion | null, root: string) => {
      if (!version) return setVersionPreview(null);
      await flushPendingAutosave();
      const docPath = historyForRef.current;
      if (!docPath) return;
      // A sheet comes back where it was once the version is put away.
      if (frontSheetRef.current) captureActiveScroll();
      setVersionPreview({ version, by: version.by, root, docPath });
    },
    [flushPendingAutosave, captureActiveScroll],
  );

  // Undoing a restore is another restore, of the version the first one
  // replaced. The history is the undo; ⌘Z is not promised for it.
  const undoRestore = useCallback(
    async (docPath: string, root: string, replaced: VersionAt) => {
      try {
        await flushPendingAutosave();
        await backend.history?.restore(root, docPath, replaced);
        setHistoryToken((t) => t + 1);
      } catch (e) {
        pushToast("error", `Couldn't undo that restore: ${errText(e)}`);
      }
    },
    [flushPendingAutosave, pushToast],
  );

  // One call does all of it: it keeps what is there, writes the version's
  // text with its comments and its view, and keeps what that made. Nothing
  // is asked first, because nothing is lost: what it replaced is in the
  // history, and one press away in the notice.
  const restoreVersion = useCallback(
    async (docPath: string, root: string, version: VersionAt, by: string | null) => {
      const history = backend.history;
      if (!history) return;
      try {
        await flushPendingAutosave();
        const facts = workspaceRoot ? await backend.documents.facts(workspaceRoot, docPath).catch(() => null) : null;
        const replaced = await history.restore(root, docPath, version);
        setVersionPreview(null);
        setHistoryToken((t) => t + 1);
        const words = restoredWords(version, whoIs(by), replaced ? whoIs(facts?.editedBy ?? null) : undefined);
        pushToast("done", words, ...(replaced ? [{ label: "Undo", run: () => void undoRestore(docPath, root, replaced) }] : []));
      } catch (e) {
        pushToast("error", `Couldn't restore that version: ${errText(e)}`);
      }
    },
    [flushPendingAutosave, pushToast, undoRestore, whoIs, workspaceRoot],
  );

  /* ---------- The workspace, as it was ------ */

  // Read once, for both surfaces: the sidebar's row wants the count and the
  // column wants the list, and working it out is a walk of the retained
  // snapshots. Re-read whenever the tree does — a restore, a delete and a
  // sync all bump that token.
  useEffect(() => {
    const versions = backend.versions;
    if (!libraryDir || !versions) {
      setDeletedFiles([]);
      return;
    }
    let cancelled = false;
    void versions
      .deleted(libraryDir)
      .then((files) => {
        if (!cancelled) setDeletedFiles(files);
      })
      // A folder whose versioner hasn't started yet simply has no row.
      .catch(() => {
        if (!cancelled) setDeletedFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [libraryDir, treeRefreshToken]);
  // A section's own deleted files, read while its column is showing — and
  // those of each shared folder inside it, which keeps a history of its own.
  const sharedFoldersSaid = JSON.stringify(
    (cloudForRoot?.spaces ?? []).filter((sp) => sp.kind === "folder" && sp.path !== "").map((sp) => `${cloudForRoot?.root}/${sp.path}`),
  );
  useEffect(() => {
    const versions = backend.versions;
    if (!deletedFor || !versions) {
      setSectionDeleted([]);
      return;
    }
    let cancelled = false;
    const inside = (JSON.parse(sharedFoldersSaid) as string[]).filter((dir) => dir.startsWith(`${deletedFor}/`));
    void Promise.all(
      [deletedFor, ...inside].map((root) =>
        versions.deleted(root).then(
          (files): DeletedIn => ({ root, files }),
          (): DeletedIn => ({ root, files: [] }),
        ),
      ),
    ).then((folders) => {
      if (!cancelled) setSectionDeleted(folders);
    });
    return () => {
      cancelled = true;
    };
  }, [deletedFor, treeRefreshToken, sharedFoldersSaid]);
  // What was shared from the section whose column is showing — or from
  // something shared inside it — and deleted for everyone, that this person
  // can still restore. Library holds nothing shared: its list has the
  // private libraries instead, which sit beside it.
  const deletedShares = useMemo(() => {
    if (!deletedFor) return goneLibraries;
    if (!cloudForRoot) return [];
    const rel = relPathIn(cloudForRoot.root, deletedFor);
    if (rel === null) return [];
    const within = cloudForRoot.spaces
      .filter((sp) => sp.path !== "" && (sp.path.toLowerCase() === rel.toLowerCase() || sp.path.toLowerCase().startsWith(`${rel.toLowerCase()}/`)))
      .map((sp) => sp.id);
    return cloudForRoot.spaces.filter((sp) => sp.deletedAt !== null && sp.placed && sp.parent !== null && within.includes(sp.parent));
  }, [deletedFor, cloudForRoot, goneLibraries]);
  // The superadmin's list is read when the workspace opens, when what they
  // are told changes — a library left with nobody is told to them — and
  // each time the deleted list is opened.
  const recoversIn = mayOn(cloudForRoot, "libraries.recover") ? (cloudForRoot?.root ?? null) : null;
  const toldLatest = cloudForRoot?.notifications.latest ?? 0;
  const toldUnread = cloudForRoot?.notifications.unread ?? 0;
  const deletedShowing = sidebarMode === "deleted";
  useEffect(() => {
    const shares = backend.shares;
    if (!recoversIn || !shares) {
      setUnowned([]);
      return;
    }
    let live = true;
    void shares.librariesUnowned(recoversIn).then(
      (list) => {
        if (live) setUnowned(list);
      },
      // Unreachable: what was last heard stands until it can be asked again.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [recoversIn, toldLatest, toldUnread, deletedShowing, unownedToken]);

  // The stores' statuses, read when the settings surface opens. The event
  // keeps them current while it is open, and asking at boot would only race
  // the manager's own init.
  useEffect(() => {
    const versions = backend.versions;
    if ((!versionsSettingsOpen && cloudPage !== "history") || !versions) return;
    let cancelled = false;
    void versions
      .status()
      .then((s) => {
        if (!cancelled) setVersionStatuses(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [versionsSettingsOpen, cloudPage]);

  // The last content of a deleted file, read-only — the same preview a
  // version gets, over the focused pane because the file has no tab.
  const previewDeleted = useCallback(
    (file: DeletedFile, root: string) => {
      void flushPendingAutosave();
      setVersionPreview({
        root,
        docPath: `${root}/${file.path}`,
        detached: true,
        by: null,
        version: { ...lastSeen(file), label: null },
      });
    },
    [flushPendingAutosave],
  );

  // Undoing a workspace restore is another workspace restore — of the
  // snapshot the first one left, with the same paths.
  const undoSnapshotRestore = useCallback(
    async (root: string, report: RestoreReport, paths: string[] | null) => {
      if (report.preRestoreTs == null) return;
      try {
        await backend.versions?.restoreSnapshot(root, report.preRestoreTs, paths);
      } catch (e) {
        pushToast("error", `Couldn't undo that restore: ${errText(e)}`);
      }
    },
    [pushToast],
  );

  const snapshotRestored = useCallback(
    (root: string, report: RestoreReport, paths: string[] | null) => {
      const moved = [
        report.written > 0 && `${report.written} file${report.written === 1 ? "" : "s"} written`,
        report.trashed > 0 && `${report.trashed} moved to the Trash`,
      ].filter(Boolean) as string[];
      pushToast(moved.length ? "done" : "info", moved.length ? `Restored — ${moved.join(", ")}.` : "Nothing needed changing.", {
        label: "Undo",
        run: () => void undoSnapshotRestore(root, report, paths),
      });
    },
    [pushToast, undoSnapshotRestore],
  );

  const keepMyVersion = useCallback(() => {
    const c = conflictRef.current;
    if (c) snapshotRef.current = c.theirs;
    setConflict(null);
    if (currentMarkdownRef.current !== lastSavedRef.current) {
      scheduleAutosave();
    }
  }, [scheduleAutosave]);


  // The MD/HTML view toggle for the active document. Switching to HTML
  // re-reads the rendition (freshest copy) and hides — not unmounts — the
  // markdown editor, so switching back is instant and keeps cursor, undo
  // history, and any unsaved state.
  const selectDocView = useCallback(
    async (v: DocView) => {
      if (v === docViewRef.current) return;
      // Same-document split, focused pane switching to html while the OTHER
      // pane shows markdown: the live editor must stay with the markdown
      // view (two editable Milkdown instances of one doc can't coexist), so
      // the panes swap ROLES instead — the markdown pane becomes the
      // focused/live side, this pane becomes the html split pane. Visually
      // each pane keeps showing exactly what the user chose.
      const sp = splitRef.current;
      if (sp && !sp.doc && sp.tabId === activeIdRef.current && v === "html") {
        if (sp.view === "md") {
          const htmlPath = htmlPathRef.current;
          if (!htmlPath) return;
          // Awaited: the meta reload below re-reads the entity from disk,
          // and a still-in-flight autosave (markdown + thread bodies) must
          // land first or the reload adopts a stale thread set.
          await flushPendingAutosave();
          let contents: string;
          try {
            contents = (await backend.documents.read(htmlPath)).text;
          } catch (e) {
            console.error("read failed", htmlPath, e);
            return;
          }
          await flushSidecarWrite();
          await loadEntityMeta(
            pathRef.current ?? htmlPath,
            pathRef.current ? currentMarkdownRef.current : null,
          );
          setHtmlContent(contents);
          // The surviving markdown pane keeps ITS reading position: the live
          // editor remounts over there and restores from the tab key.
          // What it showed too: the note, or the sheet it was on.
          const mirrorWrap = wrapElsRef.current[sp.side];
          const mirrorOn = sheetShownRef.current[mirrorKey(sp.tabId)] ?? null;
          adoptSheetShown(withShown(withShown(sheetShownRef.current, sp.tabId, mirrorOn), mirrorKey(sp.tabId), null));
          if (mirrorWrap) keepScroll(sp.tabId, mirrorWrap);
          remountFocusedEditor();
          setSplitState({
            side: otherSide(sp.side),
            tabId: sp.tabId,
            view: "html",
            doc: null,
          });
          return;
        }
        // Other pane already shows html → fall through to the normal html
        // switch (both panes on html renders two live previews).
      }
      const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (!tab) return;
      if (v === "html") {
        const htmlPath = htmlPathRef.current;
        if (!htmlPath) return; // no rendition — the toggle side is disabled
        captureActiveScroll(); // remember the markdown offset before hiding it
        // Awaited for the same reason as the pane-swap branch above: the
        // meta reload must see this document's landed thread bodies.
        await flushPendingAutosave();
        setFindOpen(false);
        setFindQuery(""); // find targets the markdown editor only
        let contents: string;
        try {
          contents = (await backend.documents.read(htmlPath)).text;
        } catch (e) {
          console.error("read failed", htmlPath, e);
          return; // the rendition is gone; stay on markdown
        }
        // Freshen the comment threads along with the rendition (same doc, so
        // land any pending write first — the reload round-trips it).
        await flushSidecarWrite();
        await loadEntityMeta(
          pathRef.current ?? htmlPath,
          pathRef.current ? currentMarkdownRef.current : null,
        );
        setHtmlContent(contents);
        applyDocView("html");
        viewPrefsRef.current.set(tab.path, "html");
      } else {
        if (tab.kind === "file" && isHtmlPath(tab.path)) return; // html-only doc
        applyDocView("md");
        viewPrefsRef.current.set(tab.path, "md");
        restoreActiveScroll(); // the wrap regained height; put the reader back
      }
    },
    [
      captureActiveScroll,
      flushPendingAutosave,
      applyDocView,
      restoreActiveScroll,
      flushSidecarWrite,
      loadEntityMeta,
      remountFocusedEditor,
      setSplitState,
      adoptSheetShown,
      keepScroll,
    ],
  );
  selectDocViewRef.current = selectDocView;

  /* ---------- Split view operations ---------- */

  // Swap which pane holds the FOCUSED document (two-document splits only —
  // a same-document split has one machinery and nothing to swap). A pure
  // role exchange: neither editor remounts (keys are per-document), so
  // caret, scroll, and undo history survive in both panes. By default the
  // panes stay physically put (split.side flips); `toFocusSide` pins the
  // promoted document to a specific side instead (drag-and-drop placement).
  const swapFocus = useCallback(
    async (toFocusSide?: PaneSide) => {
      const s = splitRef.current;
      if (!s || !s.doc) return;
      const incoming = s.doc;
      const incomingTabId = s.tabId;
      const incomingView = s.view;
      const incomingMd = companionMdRef.current;
      // Outgoing flushes read their targets synchronously; the writes land
      // later and commit into the stashed record (see writeToDisk).
      flushPendingAutosave();
      void flushSidecarWrite();
      captureActiveScroll();
      editorRef.current?.clearSearch(); // highlights follow focus, not the pane
      // Stash the outgoing document, hydrate the machinery from the incoming.
      const outgoing = stashActiveDoc();
      const outgoingTabId = activeIdRef.current;
      const outgoingView = docViewRef.current;
      companionMdRef.current = {
        md: currentMarkdownRef.current,
        baseline: lastSavedRef.current,
        baselined: baselineCapturedRef.current,
      };
      const incomingHtmlOnly = incoming.kind === "file" && isHtmlPath(incoming.path);
      pathRef.current =
        incoming.missing || incomingHtmlOnly || holdsNoDocument(incoming) ? null : incoming.path;
      snapshotRef.current = incoming.snapshot;
      currentMarkdownRef.current = incomingMd.baselined ? incomingMd.md : incoming.contents;
      lastSavedRef.current = incomingMd.baselined ? incomingMd.baseline : incoming.contents;
      baselineCapturedRef.current = incomingMd.baselined;
      setInitialMarkdown(incoming.contents);
      htmlPathRef.current = incoming.htmlPath;
      setHasHtml(incoming.hasHtml);
      setHtmlContent(incoming.htmlContent);
      htmlContentRef.current = incoming.htmlContent;
      htmlThreadsRef.current = incoming.threads;
      setHtmlThreads(incoming.threads);
      htmlSidecarExistsRef.current = incoming.sidecarExists;
      mdThreadsRef.current = incoming.mdThreads;
      mdOrphansRef.current = incoming.mdOrphans;
      setMdOrphans(incoming.mdOrphans);
      // The promoted document's frontmatter block becomes the one the writers
      // re-attach; without this the next save would prepend the demoted
      // document's block to this one.
      frontmatterRef.current = incoming.head;
      diskHeadRef.current = incoming.head;
      setFrontmatter(incoming.head);
      // The promoted pane keeps its mounted editor (no remount on a swap), so
      // this only re-points the meta writer at the incoming document's
      // records — the widths on screen are already the ones it mounted with.
      adoptTableWidths(incoming.tcols);
      adoptLinkRecords(incoming.metaLinks);
      adoptPersonRecords(incoming.metaPeople);
      metaForeignRef.current = incoming.metaForeign;
      setConflict(incoming.conflict);
      applyDocView(incomingView);
      setCommentCount(0); // the promoted editor re-reports on its readOnly flip
      const dirtyNow = currentMarkdownRef.current !== lastSavedRef.current;
      setDirty(dirtyNow && !incoming.missing);
      if (dirtyNow && pathRef.current && !incoming.conflict) scheduleAutosave();
      setSplitState({
        side: toFocusSide ? otherSide(toFocusSide) : otherSide(s.side),
        tabId: outgoingTabId ?? "",
        view: outgoingView,
        doc: outgoing,
      });
      activeIdRef.current = incomingTabId;
      loadTicketRef.current += 1; // a load still in flight is for a document that just lost focus
      loadedIdRef.current = incomingTabId; // its editor is mounted; the machinery is its now
      setActiveId(incomingTabId);
      writeStoredSession(tabsRef.current, incomingTabId);
      // Same watch set, roles flipped — no re-arm needed.
    },
    [
      flushPendingAutosave,
      flushSidecarWrite,
      captureActiveScroll,
      stashActiveDoc,
      adoptTableWidths,
      adoptLinkRecords,
      adoptPersonRecords,
      applyDocView,
      scheduleAutosave,
      setSplitState,
    ],
  );
  swapFocusRef.current = swapFocus;

  // Open the ACTIVE document in the other pane too (VS Code's "split
  // editor"): the new pane duplicates the current view by default — the
  // user then picks MD/HTML per pane from the headers. A duplicated
  // markdown view makes the new pane a read-only mirror; a rendition view
  // makes it a second live preview. `view` overrides for session restore.
  const splitSameDoc = useCallback(
    async (side: PaneSide = "right", view?: DocView) => {
      const id = activeIdRef.current;
      if (!id) return;
      const tab = tabsRef.current.find((t) => t.id === id);
      if (!tab || tab.missing || holdsNoDocument(tab)) return;
      const htmlOnly = tab.kind === "file" && isHtmlPath(tab.path);
      let v: DocView = view ?? docViewRef.current;
      if (htmlOnly) v = "html";
      if (v === "html" && !htmlPathRef.current) v = "md"; // no rendition on disk
      if (v === "html" && htmlContentRef.current == null) {
        // Restoring an md|html arrangement: the rendition isn't loaded yet.
        const htmlPath = htmlPathRef.current!;
        try {
          const r = await backend.documents.read(htmlPath);
          setHtmlContent(r.text);
          htmlContentRef.current = r.text;
        } catch (e) {
          console.error("read failed", htmlPath, e);
          v = "md"; // rendition vanished; fall back to a markdown mirror
        }
      }
      if (v === "md") {
        if (docViewRef.current === "html") {
          // Normalize: a markdown pane is always the live side. Bring the
          // hidden editor forward here; the new pane shows the rendition.
          applyDocView("md");
          restoreActiveScroll();
          v = "html";
          if (htmlContentRef.current == null) return; // nothing loaded to show
        } else {
          setMirror((m) => ({ content: currentMarkdownRef.current, seq: m.seq + 1 }));
        }
      }
      setSplitState({ side, tabId: id, view: v, doc: null });
    },
    [applyDocView, restoreActiveScroll, setSplitState],
  );
  splitSameDocRef.current = splitSameDoc;

  // Open a tab in the split pane (two-document split), or re-side an
  // existing one. Opening the ACTIVE tab routes to the same-document split.
  const openInPane = useCallback(
    async (tabId: string, side: PaneSide, view?: DocView) => {
      const s = splitRef.current;
      if (tabId === activeIdRef.current) {
        if (s && !s.doc) {
          if (s.side !== side) setSplitState({ ...s, side });
          return;
        }
        await splitSameDoc(side, view);
        return;
      }
      if (s && s.tabId === tabId && s.doc) {
        if (s.side !== side) setSplitState({ ...s, side });
        return;
      }
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;
      const { doc, view: resolvedView, note } = await loadCompanionDoc(tab, view);
      companionMdRef.current = { md: "", baseline: "", baselined: false };
      bumpEditorSeq(tabId);
      setSplitState({ side, tabId, view: resolvedView, doc });
      await refreshWatchSet();
      if (note) await takeNoteRef.current(tabId, note);
    },
    [splitSameDoc, loadCompanionDoc, setSplitState, refreshWatchSet, bumpEditorSeq],
  );
  openInPaneRef.current = openInPane;

  // Retry a split pane whose document failed to read (ghost pane): re-run
  // the load in place.
  const retryCompanion = useCallback(async () => {
    const s = splitRef.current;
    if (!s || !s.doc) return;
    const tab = tabsRef.current.find((t) => t.id === s.tabId);
    if (!tab) return;
    const { doc, view, note } = await loadCompanionDoc(tab, s.view);
    companionMdRef.current = { md: "", baseline: "", baselined: false };
    bumpEditorSeq(s.tabId);
    setSplitState({ ...s, view, doc });
    await refreshWatchSet();
    if (note) await takeNoteRef.current(s.tabId, note);
  }, [loadCompanionDoc, bumpEditorSeq, setSplitState, refreshWatchSet]);

  // The unfocused pane's HtmlView gets an inert threads sink (its comment
  // layer is disabled; mutations only flow once promoted). The mirror
  // editor is asked for no markdown at all (nothing of it is tracked).
  const noopThreadsChange = useCallback(() => {}, []);

  // Close the split (the focused document takes the whole area again; the
  // other pane's tab stays open in the strip).
  const closeSplit = useCallback(async () => {
    if (!splitRef.current) return;
    captureCompanionScroll();
    setSplitState(null);
    await refreshWatchSet();
  }, [captureCompanionScroll, setSplitState, refreshWatchSet]);

  // A pane header's ✕. Closing the FOCUSED pane of a two-document split
  // promotes the other document first (VS Code group semantics); closing the
  // focused pane of a same-document split keeps the surviving pane's view.
  const closePane = useCallback(
    async (side: PaneSide) => {
      const s = splitRef.current;
      if (!s) return;
      if (side === s.side) {
        await closeSplit();
        return;
      }
      // Closing the focused pane.
      if (s.doc) {
        await swapFocus();
        await closeSplit();
      } else {
        if (s.view === "md") {
          // The pane that stays showed the note or one of its sheets, at
          // its own place: the note's one editor takes both over.
          const wrap = wrapElsRef.current[s.side];
          adoptSheetShown(withShown(sheetShownRef.current, s.tabId, sheetShownRef.current[mirrorKey(s.tabId)] ?? null));
          if (wrap) keepScroll(s.tabId, wrap);
        }
        setSplitState(null);
        if (s.view === "html" && docViewRef.current !== "html") {
          await selectDocView("html"); // keep showing what the user kept
        }
        // Both-markdown: the mirror pane closes into the live editor —
        // nothing to switch.
      }
    },
    [closeSplit, swapFocus, setSplitState, selectDocView, adoptSheetShown, keepScroll],
  );

  // The split pane's MD/HTML toggle.
  const setCompanionView = useCallback(
    async (v: DocView) => {
      const s = splitRef.current;
      if (!s || v === s.view) return;
      if (!s.doc) {
        // Same-document split pane.
        const tab = tabsRef.current.find((t) => t.id === s.tabId);
        if (!tab) return;
        if (v === "html") {
          // Mirror → rendition (the classic md | html arrangement).
          const htmlPath = htmlPathRef.current;
          if (!htmlPath) return;
          if (htmlContentRef.current == null) {
            try {
              const r = await backend.documents.read(htmlPath);
              setHtmlContent(r.text);
              htmlContentRef.current = r.text;
            } catch (e) {
              console.error("read failed", htmlPath, e);
              return;
            }
          }
          captureCompanionScroll(); // the mirror is about to unmount
          setSplitState({ ...s, view: "html" });
        } else if (!(tab.kind === "file" && isHtmlPath(tab.path))) {
          if (docViewRef.current === "md") {
            // Both panes on markdown: this one becomes the read-only mirror.
            setMirror((m) => ({ content: currentMarkdownRef.current, seq: m.seq + 1 }));
            setSplitState({ ...s, view: "md" });
          } else {
            // Focused pane shows html; the user wants markdown HERE. The
            // live editor follows the markdown view: this pane becomes the
            // focused side, the html preview keeps the other pane.
            flushPendingAutosave();
            remountFocusedEditor();
            applyDocView("md");
            setSplitState({
              side: otherSide(s.side),
              tabId: s.tabId,
              view: "html",
              doc: null,
            });
          }
        }
        return;
      }
      if (v === "html") {
        if (!s.doc.htmlPath) return;
        let contents = s.doc.htmlContent;
        if (contents == null) {
          try {
            contents = (await backend.documents.read(s.doc.htmlPath)).text;
          } catch (e) {
            console.error("read failed", s.doc.htmlPath, e);
            return;
          }
        }
        captureCompanionScroll(); // the markdown pane is about to unmount
        viewPrefsRef.current.set(s.doc.path, "html");
        setSplitState({ ...s, view: "html", doc: { ...s.doc, htmlContent: contents } });
      } else {
        if (s.doc.kind === "file" && isHtmlPath(s.doc.path)) return; // html-only doc
        viewPrefsRef.current.set(s.doc.path, "md");
        companionMdRef.current = { md: "", baseline: "", baselined: false };
        setSplitState({ ...s, view: "md" });
      }
    },
    [
      captureCompanionScroll,
      setSplitState,
      flushPendingAutosave,
      remountFocusedEditor,
      applyDocView,
    ],
  );

  // The split pane's markdown editor reports every serialization here. It is
  // read-only, so the only "edits" that can originate there are comment-rail
  // mutations — and any real edit PROMOTES the pane, so the autosave
  // machinery picks it up (the swap hydration compares the edited content
  // against the stashed baseline and schedules the save). The mount-time
  // serialization is the baseline.
  // The split pane's editor showed its links anew: the same as for the
  // focused one (onActiveRelinked), for the pane's own record.
  const onCompanionRelinked = useCallback((md: string) => {
    const t = companionMdRef.current;
    if (!t.baselined) return;
    if (t.md === t.baseline) t.baseline = md;
    t.md = md;
  }, []);

  const onCompanionMarkdownChange = useCallback((md: string) => {
    const t = companionMdRef.current;
    if (!t.baselined) {
      companionMdRef.current = { md, baseline: md, baselined: true };
      return;
    }
    if (md === t.md) return;
    t.md = md;
    const s = splitRef.current;
    if (!s || !s.doc) return;
    void swapFocusRef.current();
  }, []);

  // Promote the split pane to focused. Fired by pointerdown on the pane (and
  // by the bridge's gesture report for html panes — the iframe swallows
  // clicks). Same-document splits have nothing to promote.
  const promotePane = useCallback((side: PaneSide) => {
    const s = splitRef.current;
    if (!s || s.side !== side || !s.doc) return;
    void swapFocusRef.current();
  }, []);

  /* ---------- Split scroll sync ---------- */

  // Proportional sync: the hovered pane publishes its scroll fraction, the
  // other follows. Programmatic follows are muted (wrap scrolls: a
  // timestamp; iframe scrolls: bridge-side), so the panes can never feed
  // back into each other.
  const applyRatioToSide = useCallback((side: PaneSide, ratio: number) => {
    const html = htmlHandlesRef.current[side];
    if (html) {
      html.scrollToRatio(ratio);
      return;
    }
    const wrap = wrapElsRef.current[side];
    if (!wrap) return;
    const range = wrap.scrollHeight - wrap.clientHeight;
    if (range <= 0) return;
    scrollMuteRef.current[side] = performance.now();
    release(wrap);
    wrap.scrollTop = ratio * range;
  }, []);

  const publishPaneScroll = useCallback(
    (side: PaneSide, ratio: number) => {
      if (!splitRef.current || !syncScrollRef.current) return;
      if (hoverSideRef.current !== null && hoverSideRef.current !== side) return;
      applyRatioToSide(otherSide(side), ratio);
    },
    [applyRatioToSide],
  );

  const handleWrapScroll = useCallback(
    (side: PaneSide) => {
      const wrap = wrapElsRef.current[side];
      if (!wrap || !splitRef.current || !syncScrollRef.current) return;
      if (performance.now() - scrollMuteRef.current[side] < 200) return; // our own set
      const range = wrap.scrollHeight - wrap.clientHeight;
      if (range <= 0) return;
      publishPaneScroll(side, wrap.scrollTop / range);
    },
    [publishPaneScroll],
  );

  /* ---------- Tab drag-out → split drop zones ---------- */

  const dropSideForPointer = useCallback((x: number, y: number): PaneSide | null => {
    const area = editorAreaRef.current;
    if (!area) return null;
    const r = area.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    return x < r.left + r.width / 2 ? "left" : "right";
  }, []);

  const handleTabDragOut = useCallback(
    (tabId: string, x: number, y: number) => {
      setTabDrop({ tabId, side: dropSideForPointer(x, y) });
    },
    [dropSideForPointer],
  );

  const handleTabDragCancel = useCallback(() => setTabDrop(null), []);

  // Land a tab on a pane half. Shared by the tab-bar drag and (through the
  // path resolver below) the sidebar's file drag.
  const commitTabDrop = useCallback(
    async (tabId: string, side: PaneSide) => {
      const s = splitRef.current;
      const focusedSide = focusedSideOf(s);
      if (tabId === activeIdRef.current) {
        if (s) {
          // Dropping the active tab moves the FOCUSED pane to that half
          // (the other pane takes the opposite side). React remounts the
          // focused editor in its new parent — refresh it from live content
          // first, or the remount would resurrect (and then autosave) the
          // last-loaded text over real edits.
          if (focusedSide !== side) {
            flushPendingAutosave();
            captureActiveScroll();
            captureCompanionScroll(); // the other pane's editor re-parents too
            if (docViewRef.current === "md") remountFocusedEditor();
            setSplitState({ ...s, side: otherSide(side) });
          }
        } else {
          // No split yet: duplicate the active doc; the new pane lands on
          // the half it was dropped on.
          await splitSameDoc(side);
        }
        return;
      }
      if (s && s.tabId === tabId && s.doc) {
        if (side === focusedSide) {
          await swapFocus(side); // promote INTO the half it was dropped on
        } else if (s.side !== side) {
          setSplitState({ ...s, side });
        }
        return;
      }
      if (side === focusedSide && s) {
        await switchTab(tabId); // replace the focused pane's document
      } else {
        await openInPane(tabId, side);
      }
    },
    [
      setSplitState,
      splitSameDoc,
      swapFocus,
      openInPane,
      switchTab,
      flushPendingAutosave,
      remountFocusedEditor,
      captureActiveScroll,
      captureCompanionScroll,
    ],
  );

  // Land a sheet's tab on a pane half. Its note in front, alone or in both
  // panes: the sheet goes to the half it was dropped on, and a half that
  // showed it until then has the note. Where the half it lands on is not
  // the note's own editor (one pane until now, or the note's second view),
  // the sheet is read-only there, as a second view of a note is, and the
  // other half is the one to type in. Any other sheet goes where its
  // note's tab would, and the note shows it there.
  const commitSheetDrop = useCallback(
    async (sheetId: string, side: PaneSide) => {
      const sheet = sheetsRef.current.find((o) => o.id === sheetId);
      if (!sheet) return;
      const s = splitRef.current;
      if (sheet.tabId !== activeIdRef.current || (s && s.doc)) {
        showSheetAt(sheet.tabId, sheet.id);
        await commitTabDrop(sheet.tabId, side);
        return;
      }
      const beside = !s ? docViewRef.current === "md" : s.side === side && s.view === "md";
      if (!beside) {
        await switchToSheet(sheet.id);
        return;
      }
      showSheetAt(mirrorKey(sheet.tabId), sheet.id);
      if (sheetShownRef.current[sheet.tabId] === sheet.id) showSheetAt(sheet.tabId, null);
      if (!s) await splitSameDoc(side, "md");
    },
    [showSheetAt, commitTabDrop, splitSameDoc, switchToSheet],
  );

  const handleTabDragEnd = useCallback(
    (tabId: string, x: number, y: number, sheetId?: string) => {
      setTabDrop(null);
      const side = dropSideForPointer(x, y);
      if (!side) return;
      void (sheetId ? commitSheetDrop(sheetId, side) : commitTabDrop(tabId, side));
    },
    [dropSideForPointer, commitTabDrop, commitSheetDrop],
  );

  /* ---------- Sidebar file drag → panes ---------- */

  // The sidebar streams file-row drags that leave the tree; the same drop
  // overlay lights up and dropping opens the file in that pane — as a new
  // tab when it isn't open yet.
  const handleTreeDragToEditor = useCallback(
    (_path: string, x: number, y: number) => {
      setTabDrop({ tabId: "", side: dropSideForPointer(x, y) });
    },
    [dropSideForPointer],
  );

  const handleTreeDragCancel = useCallback(() => setTabDrop(null), []);

  const handleTreeDropToEditor = useCallback(
    (path: string, x: number, y: number) => {
      setTabDrop(null);
      const side = dropSideForPointer(x, y);
      if (!side) return;
      void (async () => {
        // An html file whose markdown sibling exists opens as that document
        // (same pairing rule as openTab).
        let target = path;
        if (isHtmlPath(target)) {
          const md = mdSiblingOf(target);
          const paired = await backend.documents.exists(md).catch(() => false);
          if (paired) {
            viewPrefsRef.current.set(md, "html");
            target = md;
          }
        }
        const existing = tabsRef.current.find((t) => t.path === target);
        if (existing) {
          await commitTabDrop(existing.id, side);
          return;
        }
        const tab: Tab = { id: uuid(), kind: "file", path: target };
        if (side === focusedSideOf(splitRef.current)) {
          // Focused half (or no split yet, left half): a normal open.
          await appendAndActivate(tab);
          return;
        }
        // The other half: add the tab WITHOUT activating, open it there.
        const nextTabs = [...tabsRef.current, tab];
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        writeStoredSession(nextTabs, activeIdRef.current);
        await openInPane(tab.id, side);
      })();
    },
    [dropSideForPointer, commitTabDrop, appendAndActivate, openInPane],
  );

  // The tab-bar split button / ⌘⇧\: open the active document in a second
  // pane (VS Code's split-editor semantics — pick per-pane views from the
  // headers afterwards); toggle off when already split.
  const toggleSplit = useCallback(async () => {
    if (splitRef.current) {
      await closeSplit();
      return;
    }
    await splitSameDoc("right");
  }, [closeSplit, splitSameDoc]);

  /* ---------- Untitled notes: saving and closing ----------
     An untitled note is unsaved for as long as it has text (tabs.ts), and it
     stops being one in exactly two ways: it is saved to a file — its tab
     becomes that file's tab, in place — or its tab closes, and the note is
     gone. So closing one that has text is asked, never assumed (closeTab).
     Quitting is not closing: the window session and the buffers bring every
     note back, still unsaved, at the next launch. */

  // Move the active untitled note into the real file `chosen`. Every Save As
  // path ends here — the in-app prompt (a workspace is open) and the native
  // dialog (none is). Resolves false, with the note exactly as it was, if the
  // file could not be written.
  const saveUntitledTo = useCallback(
    async (note: UntitledTab, chosen: string): Promise<boolean> => {
      if (activeIdRef.current !== note.id) return false;
      catchUpWithEditor();
      if (autosaveTimerRef.current != null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const contents = currentMarkdownRef.current;
      const hybrid = extractMarkdown(splitLinkRecords(contents).md).md;
      // The rendition beside the chosen name, if one is already there — probed
      // before the write, because its meta is adopted below.
      const sibling = htmlSiblingOf(chosen);
      const siblingExists = await backend.documents.exists(sibling).catch(() => false);
      // The file first, and on its own: if it cannot be written, nothing has
      // changed, and the note is still an untitled note with all of its text.
      let snapshot: Rev | null;
      try {
        // Save As: over whatever the chosen name holds.
        snapshot = (
          await backend.documents.save(chosen, { text: frontmatterRef.current + hybrid }, null)
        ).rev;
      } catch (e) {
        console.error("save failed", chosen, e);
        pushToast("error", `Couldn't save ${basename(chosen)}. The note is still unsaved.`);
        if (currentMarkdownRef.current !== lastSavedRef.current) scheduleAutosave();
        return false;
      }
      // From here the document IS the file. The chosen stem may already have
      // an entity meta (an existing rendition with comments): adopt it before
      // composing ours — writeToDisk builds the meta from the app refs, and
      // the note's own would clobber it. The note's unanchored bodies and its
      // table widths ride along; where both have a record, the file's wins.
      const noteOrphans = mdOrphansRef.current;
      const noteTableWidths = tableWidthsRef.current;
      await loadEntityMeta(chosen, contents);
      if (noteOrphans.length > 0) {
        const have = new Set(mdOrphansRef.current.map((t) => t.id));
        const merged = [...mdOrphansRef.current, ...noteOrphans.filter((t) => !have.has(t.id))];
        mdOrphansRef.current = merged;
        setMdOrphans(merged);
      }
      if (noteTableWidths.length > 0) {
        const have = new Set(tableWidthsRef.current.map((t) => t.id));
        adoptTableWidths([
          ...tableWidthsRef.current,
          ...noteTableWidths.filter((t) => !have.has(t.id)),
        ]);
      }
      pathRef.current = chosen;
      snapshotRef.current = snapshot;
      lastDiskMdRef.current = hybrid;
      // The markdown is on disk already, so this lands what is left: the
      // thread bodies in the file's meta, and the saved baseline.
      await writeToDisk(chosen, contents);
      // The buffer is finished with — before the tab changes, so a crash in
      // between leaves a saved file and nothing to "recover" beside it.
      await discardUntitled(note.path).catch((e) => console.error("discard untitled failed", e));
      // The tab becomes the file's, in place.
      const nextTabs = tabsRef.current.map(
        (t): Tab => (t.id === note.id ? { id: t.id, kind: "file", path: chosen } : t),
      );
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      writeStoredSession(nextTabs, activeIdRef.current);
      // The rendition enables the view toggle and joins the watch set.
      htmlPathRef.current = siblingExists ? sibling : null;
      setHasHtml(siblingExists);
      await refreshWatchSet();
      setTreeRefreshToken((t) => t + 1); // the new file may have landed in the workspace tree
      return true;
    },
    [
      catchUpWithEditor,
      writeToDisk,
      scheduleAutosave,
      pushToast,
      loadEntityMeta,
      adoptTableWidths,
      refreshWatchSet,
    ],
  );

  // Save the active untitled note: decide where, then move it there. Resolves
  // true once the note is a file, false if the question was dismissed. With a
  // workspace open there is no Finder navigation (VS Code-style): the
  // destination is already decided by context — the sidebar's selected
  // folder, the selected file's folder, or the sidebar's first list (Library,
  // when connected) — so the in-app prompt only asks for a name. With none, the native Save dialog is the
  // only way to pick a location.
  const saveUntitled = useCallback(async (): Promise<boolean> => {
    catchUpWithEditor();
    const note = tabsRef.current.find((t) => t.id === activeIdRef.current);
    if (!note || note.kind !== "untitled") return false;
    const suggested = suggestedFileName(note.title);
    const sels = sidebarSelectionRef.current;
    const sel = sels[sels.length - 1] ?? null; // primary selection
    const selDir = sel ? (sel.kind === "dir" ? sel.path : dirname(sel.path)) : null;
    // Never a connected workspace's top: a note there would be in no section.
    const contextDir = selDir && selDir !== workspaceRoot ? selDir : libraryDir;
    if (contextDir) {
      savePromptDoneRef.current?.(false); // a prompt already up is superseded
      return new Promise<boolean>((resolve) => {
        savePromptDoneRef.current = resolve;
        setSavePrompt({ dir: contextDir, suggested });
      });
    }
    const chosen = await backend.localFiles?.pickSaveAs(`${suggested}.md`);
    if (!chosen) return false;
    return saveUntitledTo(note, chosen);
  }, [catchUpWithEditor, saveUntitledTo, workspaceRoot, libraryDir]);

  // Close the in-app Save As prompt and tell whoever opened it how it went.
  const settleSavePrompt = useCallback((saved: boolean) => {
    const done = savePromptDoneRef.current;
    savePromptDoneRef.current = null;
    setSavePrompt(null);
    done?.(saved);
  }, []);

  // Commit the in-app Save As prompt. Returns an error message to show under
  // the input (bad name, collision), or null once the prompt is done with.
  const commitSavePrompt = useCallback(
    async (name: string): Promise<string | null> => {
      const sp = savePrompt;
      const note = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (!sp || note?.kind !== "untitled") {
        settleSavePrompt(false); // the note went away under the prompt; nothing to save
        return null;
      }
      const trimmed = name.trim();
      if (!trimmed) return "A name is required.";
      if (/[/\\:]/.test(trimmed)) return "Names can't contain /, \\ or :";
      if (trimmed.startsWith(".")) return "Names can't start with a dot.";
      const fileName = MD_EXT_RE.test(trimmed) ? trimmed : `${trimmed}.md`;
      const target = `${sp.dir}/${fileName}`;
      let exists = false;
      try {
        exists = await backend.documents.exists(target);
      } catch {
        // If the check itself fails, fall through — the write will surface it.
      }
      if (exists) return `"${fileName}" already exists in this folder.`;
      setSavePrompt(null);
      settleSavePrompt(await saveUntitledTo(note, target));
      return null;
    },
    [savePrompt, saveUntitledTo, settleSavePrompt],
  );

  // The prompt's escape hatch: hand off to the native dialog (pre-filled with
  // the typed name) for saving somewhere outside the workspace.
  const browseSavePrompt = useCallback(
    async (name: string) => {
      const sp = savePrompt;
      const note = tabsRef.current.find((t) => t.id === activeIdRef.current);
      setSavePrompt(null);
      if (!sp || note?.kind !== "untitled") {
        settleSavePrompt(false);
        return;
      }
      const base = name.trim() || sp.suggested;
      const fileName = MD_EXT_RE.test(base) ? base : `${base}.md`;
      const chosen = await backend.localFiles?.pickSaveAs(`${sp.dir}/${fileName}`);
      settleSavePrompt(chosen ? await saveUntitledTo(note, chosen) : false);
    },
    [savePrompt, saveUntitledTo, settleSavePrompt],
  );

  // Ask what becomes of an untitled note that is about to close. One question
  // at a time: asking again answers the one already up with "cancel".
  const askUnsaved = useCallback((note: Tab): Promise<UnsavedChoice> => {
    unsavedAnswerRef.current?.("cancel");
    return new Promise<UnsavedChoice>((resolve) => {
      unsavedAnswerRef.current = resolve;
      setUnsavedPrompt({ title: tabLabel(note) });
    });
  }, []);

  const answerUnsaved = useCallback((choice: UnsavedChoice) => {
    const answer = unsavedAnswerRef.current;
    unsavedAnswerRef.current = null;
    setUnsavedPrompt(null);
    answer?.(choice);
  }, []);

  // Close a tab. Resolves false if it stayed open — which only an untitled
  // note with text in it can make happen: closing that is the end of the
  // note, so it is brought to the front and asked about first (Save… /
  // Don't Save / Cancel). A file's tab just closes: its content is on disk.
  const closeTab = useCallback(
    async (id: string): Promise<boolean> => {
      // Whether a note has text is the tab's to say — once the editor has
      // been heard: characters typed a moment ago may not have reached it.
      if (id === activeIdRef.current) catchUpWithEditor();
      const asked = tabsRef.current.find((t) => t.id === id);
      if (!asked) return true;
      if (isUnsaved(asked)) {
        if (id !== activeIdRef.current) await switchTab(id);
        if (activeIdRef.current !== id) return false;
        const choice = await askUnsaved(asked);
        if (choice === "cancel") return false;
        if (choice === "save" && !(await saveUntitled())) return false;
      }
      // Re-read: a note that was just saved is a file tab now.
      const tab = tabsRef.current.find((t) => t.id === id);
      if (!tab) return true;
      // An untitled note closing — discarded, or never typed in — ends here.
      // Its writers stand down first: an autosave or a meta write landing
      // after the delete below would put the buffer back.
      if (tab.kind === "untitled" && id === activeIdRef.current) {
        if (autosaveTimerRef.current != null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        if (sidecarWriteTimerRef.current != null) {
          window.clearTimeout(sidecarWriteTimerRef.current);
          sidecarWriteTimerRef.current = null;
        }
        lastSavedRef.current = currentMarkdownRef.current; // nothing left to flush
      }
      // Split bookkeeping next, so the close below never leaves a pane
      // pointing at a closed tab — and closing the focused half of a
      // two-document split hands the area to the OTHER document instead of
      // loading a neighbor over it.
      const s = splitRef.current;
      if (s) {
        if (id === activeIdRef.current && s.doc && s.tabId !== id) {
          await swapFocus();
          await closeSplit();
        } else if (s.tabId === id || id === activeIdRef.current) {
          await closeSplit();
        }
      }
      const isActive = id === activeIdRef.current;
      if (tab.kind === "untitled") {
        await discardUntitled(tab.path).catch((e) => console.error("discard untitled failed", e));
      } else if (isActive) {
        flushPendingAutosave();
      }

      scrollPositionsRef.current.delete(id);
      editorSeqRef.current.delete(id);
      const opener = openerRef.current.get(id);
      openerRef.current.delete(id);
      const idx = tabsRef.current.findIndex((t) => t.id === id);
      const remaining = tabsRef.current.filter((t) => t.id !== id);
      const nextActive =
        remaining.length === 0
          ? null
          : isActive
            ? opener !== undefined && remaining.some((t) => t.id === opener)
              ? opener
              : remaining[Math.min(idx, remaining.length - 1)].id
            : activeIdRef.current;
      tabsRef.current = remaining;
      activeIdRef.current = nextActive;
      setTabs(remaining);
      setActiveId(nextActive);
      writeStoredSession(remaining, nextActive);
      if (nextActive === null) {
        await clearActiveDoc();
      } else if (isActive) {
        const target = remaining.find((t) => t.id === nextActive);
        if (target) await loadActiveContent(target);
      }
      return true;
    },
    [
      catchUpWithEditor,
      switchTab,
      askUnsaved,
      saveUntitled,
      flushPendingAutosave,
      clearActiveDoc,
      loadActiveContent,
      swapFocus,
      closeSplit,
    ],
  );

  // A markdown note came beside a page that was html alone (an agent wrote
  // it, sync brought it): the page is that note's from now on, and the tab
  // that showed the page is the note's, still on the page, with the note a
  // click away. Where the note is open in another tab already, that tab is
  // the document's, and this one closes.
  const takeNote = useCallback(
    async (tabId: string, note: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || tab.kind !== "file" || tab.path === note) return;
      viewPrefsRef.current.set(note, "html");
      const holder = tabsRef.current.find((t) => t.path === note);
      if (holder) {
        if (tabId === activeIdRef.current) await switchTab(holder.id);
        await closeTab(tabId);
        return;
      }
      const next: Tab = { ...tab, path: note };
      const nextTabs = tabsRef.current.map((t) => (t.id === tabId ? next : t));
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      writeStoredSession(nextTabs, activeIdRef.current);
      if (tabId === activeIdRef.current) {
        await loadActiveContent(next);
        return;
      }
      if (splitRef.current?.doc && splitRef.current.tabId === tabId) {
        const { doc, view } = await loadCompanionDoc(next, "html");
        const s = splitRef.current;
        if (!s?.doc || s.tabId !== tabId) return;
        companionMdRef.current = { md: "", baseline: "", baselined: false };
        bumpEditorSeq(tabId);
        setSplitState({ ...s, view, doc });
        await refreshWatchSet();
      }
    },
    [switchTab, closeTab, loadActiveContent, loadCompanionDoc, bumpEditorSeq, setSplitState, refreshWatchSet],
  );
  takeNoteRef.current = takeNote;

  // Close several tabs (a tab's menu: Close other tabs, to the right, all).
  // The active tab closes last, or `keep` comes to the front first, so no
  // tab that is about to close is loaded on the way. A note's Cancel stops
  // the rest, as it stops a window closing.
  const closeTabs = useCallback(
    async (ids: string[], keep: string | null) => {
      if (keep && activeIdRef.current && ids.includes(activeIdRef.current)) await switchTab(keep);
      const active = activeIdRef.current;
      const order = [...ids.filter((id) => id !== active), ...ids.filter((id) => id === active)];
      for (const id of order) if (!(await closeTab(id))) return;
    },
    [switchTab, closeTab],
  );

  // Delete a file or folder (⌘⌫ / the sidebar's context menu). Where a
  // delete can be taken back the backend hands over how (on a Mac: straight
  // back out of the Trash, leaving no stale copy), and undoDelete keeps it.
  // Any tabs on the entry (or inside it, for a folder) are closed first.
  // ⌘Z's undo of the latest delete, for the toast a delete leaves (set below).
  const undoDeleteRef = useRef<() => Promise<void>>(async () => {});
  const deleteEntry = useCallback(
    async (target: string, kind: "file" | "dir") => {
      // Close affected tabs first (flushing their content while the files still
      // exist), so the trash that follows can't be resurrected by a late
      // autosave write and the watcher has already moved to a neighbor tab.
      const affected = tabsRef.current.filter(
        (t) =>
          (t.kind === "file" || t.kind === "board") &&
          (t.path === target || (kind === "dir" && t.path.startsWith(target + "/"))),
      );
      for (const t of affected) await closeTab(t.id);
      const going = pagesGoing(cloudForRootRef.current, target, kind);
      let removed: Removed;
      try {
        removed = await backend.documents.remove(target, kind);
      } catch (e) {
        console.error("delete failed", e);
        alert(`Could not delete ${target}\n${e}`);
        return;
      }
      // A document's html rendition and comments go with it; one that could
      // not is said, the document itself being gone already.
      for (const left of removed.left) {
        console.error("delete failed", left.error);
        alert(`Deleted ${basename(target)} but not its ${PART_LABEL[left.part]}.\n${left.error}`);
      }
      if (removed.undo) {
        deletedStackRef.current.push({ undo: removed.undo, openPaths: affected.map((t) => t.path), pages: going });
        // Where a delete is not asked first, what it stopped is said after.
        const line = pagesGoingLine(cloudForRootRef.current, going, true, false);
        if (line) {
          pushToast("info", `Deleted “${basename(documentStem(target))}”. ${line}`, {
            label: "Undo",
            run: () => void undoDeleteRef.current(),
          });
        }
      }
      const sels = sidebarSelectionRef.current;
      const kept = sels.filter(
        (s) => s.path !== target && !s.path.startsWith(target + "/"),
      );
      if (kept.length !== sels.length) selectSidebarEntries(kept);
      setTreeRefreshToken((t) => t + 1);
    },
    [closeTab, selectSidebarEntries, pushToast],
  );

  // Undo the most recent delete (⌘Z outside the editor): put the entry, and
  // what was deleted with it, back where it was, and reopen the tabs it
  // closed.
  const undoDelete = useCallback(async () => {
    const entry = deletedStackRef.current.pop();
    if (!entry) return;
    const { restored, failed } = await entry.undo();
    for (const f of failed) {
      console.error("undo delete failed", f.error);
      alert(`Could not restore ${f.path}\n${f.error}`);
    }
    if (!restored) return;
    setTreeRefreshToken((t) => t + 1);
    for (const p of entry.openPaths) await openTab(p);
    // The pages it stopped answer again, at the addresses they had.
    for (const { abs, page } of entry.pages) {
      await backend.cloud
        .publish(abs, { slug: page.slug, title: page.title ?? undefined, desc: page.desc ?? undefined })
        .catch((e) => pushToast("error", `Couldn't publish ${basename(documentStem(abs))} again: ${errText(e)}`));
    }
  }, [openTab, pushToast]);
  undoDeleteRef.current = undoDelete;

  // Things moved on disk, each path to `remap(path)`: repoint every piece of
  // state that keys off an old path — open tabs, the active document's
  // autosave target and watcher, the split pane, and the sidebar selection.
  const repoint = useCallback(
    async (remap: (path: string) => string) => {
      const activeBefore = tabsRef.current.find((t) => t.id === activeIdRef.current);
      let tabsChanged = false;
      const nextTabs = tabsRef.current.map((t): Tab => {
        const np = remap(t.path);
        // Back and Forward still find a file that moved.
        const steps = t.kind === "file" ? remapSteps(t.steps, remap) : undefined;
        if (np === t.path && steps === t.steps) return t;
        tabsChanged = true;
        return t.kind === "file" ? { ...t, path: np, steps } : { ...t, path: np };
      });
      if (tabsChanged) {
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        writeStoredSession(nextTabs, activeIdRef.current);
      }

      // The active document moved: retarget autosave and re-watch the new path
      // (the old watch died with the old path). The snapshot stays valid — a
      // rename doesn't touch mtime or size.
      let rewatch = false;
      if (pathRef.current) {
        const np = remap(pathRef.current);
        if (np !== pathRef.current) {
          pathRef.current = np;
          // The rendition rode along (moved above) — follow it.
          if (htmlPathRef.current) htmlPathRef.current = htmlSiblingOf(np);
          rewatch = true;
        }
      } else if (htmlPathRef.current) {
        // Active html-only document: keep the rendition path current.
        const np = remap(htmlPathRef.current);
        if (np !== htmlPathRef.current) {
          htmlPathRef.current = np;
          rewatch = true;
        }
      }

      // The split pane's document moved: follow it the same way (its tab
      // path was remapped with the tab list above; the rendition rode along
      // with the file move, so re-derive its path from the new stem).
      {
        const s = splitRef.current;
        if (s?.doc) {
          const np = remap(s.doc.path);
          if (np !== s.doc.path) {
            setSplitState({
              ...s,
              doc: {
                ...s.doc,
                path: np,
                htmlPath:
                  s.doc.htmlPath === null
                    ? null
                    : isHtmlPath(np)
                      ? np
                      : htmlSiblingOf(np),
              },
            });
            rewatch = true;
          }
        }
      }
      if (rewatch) await refreshWatchSet();

      const sels = sidebarSelectionRef.current;
      const remapped = sels.map((s) => {
        const np = remap(s.path);
        return np === s.path ? s : { ...s, path: np };
      });
      if (remapped.some((s, i) => s !== sels[i])) selectSidebarEntries(remapped);

      setTreeRefreshToken((t) => t + 1);

      // Renamed into or out of being a document (notes.txt → notes.md): the
      // open tab loads again as what it is now.
      const activeNow = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (activeBefore && activeNow && isUnsupportedTab(activeBefore) !== isUnsupportedTab(activeNow)) {
        await loadActiveContent(activeNow);
      }
    },
    [selectSidebarEntries, refreshWatchSet, setSplitState, loadActiveContent],
  );

  // Something moved on disk from `from` to `to` — everything inside a moved
  // folder with it.
  const repointMoved = useCallback(
    (from: string, to: string, kind: "file" | "dir") =>
      repoint((p) =>
        p === from ? to : kind === "dir" && p.startsWith(from + "/") ? to + p.slice(from.length) : p,
      ),
    [repoint],
  );

  // A connect or a resume moves the folder's files into `Library/` (the
  // engine's move) unless its marker says it has moved already. What is
  // being typed lands first; once the marker says the folder moved, this
  // window's tabs follow, then everything stored about it. A failed step
  // may have moved it too: a retry finds it moved.
  const moveIntoLibrary = useCallback(
    async (root: string, move: () => Promise<unknown>) => {
      const markerOf = () => backend.setup?.marker(root).catch(() => null) ?? Promise.resolve(null);
      const layoutMoved = () => backend.sync?.layoutMoved().catch(() => [] as string[]) ?? Promise.resolve([] as string[]);
      const before = (await markerOf())?.layout;
      const renamedBefore = (await layoutMoved()).includes(root);
      await flushPendingAutosave();
      await flushSidecarWrite();
      try {
        await move();
      } finally {
        if (before === undefined && (await markerOf())?.layout === LAYOUT_NOW) {
          await repoint(intoLibrary(root));
          moveStoredPathsIntoLibrary(root);
          // The tree reads how it was left again, from where it is now.
          setTreeViewEpoch((n) => n + 1);
        } else if (!renamedBefore && (await layoutMoved()).includes(root)) {
          // ONE-TIME (`fromLibraryLayout`): a folder resumed from the layout
          // before sharing in place.
          await repoint(fromLibrary(root));
          moveStoredPathsFromLibrary(root);
          setTreeViewEpoch((n) => n + 1);
        }
      }
    },
    [flushPendingAutosave, flushSidecarWrite, repoint],
  );

  // A document renamed in its folder keeps its place on the folder's board:
  // its card's key follows (`renameCard`). One moved to another folder
  // arrives there with no rank, at the end of its column.
  const followCard = useCallback(
    async (from: string, to: string) => {
      if (dirname(from) !== dirname(to) || !/\.(md|markdown|mdown|mkd|html)$/i.test(from)) return;
      const dir = dirname(from);
      const found = await backend.boards.read(dir).catch(() => null);
      const read = found ? parseBoards(found.text) : null;
      if (!found || read === null || read === "newer") return;
      const next = renameCard(read, basename(from), basename(to));
      if (next === read) return;
      await backend.boards.write(dir, serializeBoards(next), found).catch((e) => pushToast("error", errText(e)));
    },
    [pushToast],
  );

  // The notes that link to what moved, and the notes that moved, say where
  // things are now (`Documents.relink`). Not waited for: the move is done,
  // and every link opens its document by its record meanwhile.
  const relinkAfter = useCallback(
    (from: string, to: string, kind: "file" | "dir") => {
      const root = sessionWorkspaceRoot;
      if (!root || !from.startsWith(`${root}/`) || !to.startsWith(`${root}/`)) return;
      void backend.documents.relink(root, from, to, kind).then(
        (failed) => {
          if (failed.length === 0) return;
          const where = failed.length === 1 ? basename(failed[0]) : `${failed.length} notes`;
          pushToast(
            "warn",
            `Couldn't write the links in ${where} to where “${basename(to)}” is now. They still open it, and are written the next time each note is saved.`,
          );
        },
        (e) => console.error("writing the links after a move failed", e),
      );
    },
    [pushToast],
  );

  // Move or rename a file/folder on disk (the sidebar's drag-and-drop and
  // inline Rename both end here), then repoint the state that keyed off the
  // old path (`repointMoved`). Returns an error message for the caller to
  // surface (inline under the rename input, alert for a drop), or null on
  // success.
  const movePath = useCallback(
    async (from: string, to: string, kind: "file" | "dir"): Promise<string | null> => {
      // What is typed lands first. If the active document is what moves, a
      // debounced write firing mid-rename would recreate the file at the
      // path it just left; if it links to what moves, its links are written
      // on disk (`relinkAfter`), over what the editor last saved.
      await flushPendingAutosave();
      // Same for a pending comment write: land it before its sidecar (or the
      // rendition it belongs to) moves out from under it.
      await flushSidecarWrite();
      // A document's html rendition and comments move with it: the three
      // are one document, and leaving one behind would silently split it.
      let left: LeftBehind[];
      try {
        left = await backend.documents.move(from, to, kind);
      } catch (e) {
        return String(e);
      }
      for (const l of left) {
        window.alert(`Moved "${basename(from)}" but not its ${PART_LABEL[l.part]}.\n${l.error}`);
      }
      await repointMoved(from, to, kind);
      if (kind === "file") await followCard(from, to);
      relinkAfter(from, to, kind);
      return null;
    },
    [flushPendingAutosave, flushSidecarWrite, repointMoved, followCard, relinkAfter],
  );

  /* ---------- The title above the note ---------- */

  // The active note's title as it is typed: its tab, and with it the sidebar
  // row, the split pane's header and the window's title, say it at once. A
  // file's title shows over its name until the file is renamed to it; an
  // untitled note's title is its name, kept as it is typed.
  const draftTitle = useCallback((title: string) => {
    const id = activeIdRef.current;
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    let next: Tab;
    if (tab.kind === "board") return;
    if (tab.kind === "untitled") {
      if (tab.title === title) return;
      storeUntitledTitle(tab.path, title);
      next = { ...tab, title, unsaved: title !== "" || noteHasText(currentMarkdownRef.current) };
    } else {
      const over = title && title !== docName(tab) ? title : undefined;
      if (tab.title === over) return;
      next = { ...tab, title: over };
    }
    const nextTabs = tabsRef.current.map((t) => (t.id === id ? next : t));
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, []);

  // The active note's title became `title`: its file is renamed to it where
  // it is, keeping its extension. Resolves to why it couldn't be, or null.
  const renameActiveTo = useCallback(
    async (title: string): Promise<string | null> => {
      const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (tab?.kind !== "file") return null;
      const from = tab.path;
      const to = `${dirname(from)}/${title}${from.match(MD_EXT_RE)?.[0] ?? ".md"}`;
      if (to === from) return null;
      // A document is its markdown or its html: a name either has is taken.
      // A change of case alone is this document's own name.
      if (to.toLowerCase() !== from.toLowerCase()) {
        const taken = await Promise.all(
          [to, htmlSiblingOf(to)].map((p) => backend.documents.exists(p).catch(() => false)),
        );
        if (taken.some(Boolean)) return `There’s already a document called “${title}” here.`;
      }
      const problem = await movePath(from, to, "file");
      if (problem) return problem;
      // The tab followed the file; what it shows over the name is the name now.
      const moved = tabsRef.current.find((t) => t.id === tab.id);
      if (moved?.kind === "file" && moved.title === title) {
        const nextTabs = tabsRef.current.map((t) => (t.id === tab.id ? { ...moved, title: undefined } : t));
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
      }
      return null;
    },
    [movePath],
  );

  // A document made from the sidebar opens with the caret in its title.
  const openNewDocument = useCallback(
    async (path: string) => {
      await openTab(path);
      setTitleFocus(path);
    },
    [openTab],
  );

  /* ---------- Boards (src/boards.ts, src/Board.tsx) ---------- */

  // A board folder's board, in its tab: the one it has, or a new one.
  const openBoard = useCallback(
    async (dir: string) => {
      const existing = tabsRef.current.find((t) => t.kind === "board" && t.path === dir);
      if (existing) {
        if (existing.id !== activeIdRef.current) await switchTab(existing.id);
        return;
      }
      await appendAndActivate({ id: uuid(), kind: "board", path: dir });
    },
    [switchTab, appendAndActivate],
  );

  // A card clicked on the board in tab `boardId`: its note in a tab right
  // after the board's, in front — or, with ⌘, behind (`openBeside`). A note
  // with a tab already has that one come forward.
  const openFromBoard = useCallback(
    async (path: string, boardId: string, behind: boolean, titled = false) => {
      if (behind) {
        openBeside(path, boardId);
        return;
      }
      const p = await tabPathOf(path);
      const existing = tabsRef.current.find((t) => t.kind === "file" && t.path === p);
      if (existing) {
        await switchTab(existing.id);
      } else {
        const tab: DocTab = { id: uuid(), kind: "file", path: p };
        openerRef.current.set(tab.id, boardId);
        await appendAndActivate(tab, boardId);
      }
      if (titled) setTitleFocus(p);
    },
    [openBeside, tabPathOf, switchTab, appendAndActivate],
  );

  // *Show as Folder*: the file goes (the folder's history keeps it), and so
  // do the folder's board tabs.
  const showAsFolder = useCallback(
    async (dir: string) => {
      for (const t of tabsRef.current.filter((t) => t.kind === "board" && t.path === dir)) await closeTab(t.id);
      try {
        await backend.boards.remove(dir);
      } catch (e) {
        pushToast("error", errText(e));
      }
      setTreeRefreshToken((t) => t + 1);
    },
    [closeTab, pushToast],
  );

  // A board tab whose folder is gone, or no longer a board, is a ghost.
  const boardGone = useCallback((id: string, gone: boolean) => {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab || tab.kind !== "board" || !!tab.missing === gone) return;
    const nextTabs = tabsRef.current.map((t): Tab => (t.id === id ? { ...tab, missing: gone || undefined } : t));
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, []);


  /* ---------- Sections: who can open what ---------- */

  // Asked once before anything moves between folders. Three moves change who
  // can open a thing, and say so first: one that lets more people open it;
  // one that takes something shared into Library, where it is everyone's and
  // no share of its own; and one into no section, which stops it syncing and
  // takes it off every other device. Every other move just happens. The
  // iPhone asks the first two in the same words (`Sections.moveQuestion`,
  // ios/DoklinKit) — change both.
  const confirmMove = useCallback(
    async (entries: SidebarSelection[], toDir: string): Promise<boolean> => {
      const cloud = cloudForRootRef.current;
      const toRel = cloud ? relPathIn(cloud.root, toDir) : null;
      if (!cloud || toRel === null || entries.length === 0) return true;
      const one = entries.length === 1;
      const label = (en: SidebarSelection) =>
        en.kind === "file" ? basename(en.path).replace(/\.(md|markdown|mdown|mkd|html)$/i, "") : basename(en.path);
      const what = one ? `“${label(entries[0])}”` : `${entries.length} items`;
      const to = placeOf(cloud, toRel);
      const from = (en: SidebarSelection) => {
        const rel = relPathIn(cloud.root, en.path);
        return rel === null ? null : placeOf(cloud, rel);
      };
      if (to.kind === "nowhere") {
        // Only what syncs now has devices to leave.
        if (!entries.some((en) => (from(en)?.kind ?? "nowhere") !== "nowhere")) return true;
        return askUser({
          title: `Move ${what} to “${basename(toDir)}”?`,
          body: `Nothing there syncs: ${one ? "it stays on this Mac and is" : "they stay on this Mac and are"} removed from every other device.`,
          confirm: "Move",
        });
      }
      const gains = new Set<string>();
      for (const en of entries) {
        const p = from(en);
        const who = p === null ? null : widerAudience(cloud, p, to);
        if (who) gains.add(who);
      }
      // What is shared among them, or inside a folder among them: in Library
      // it is everyone's, and nothing is shared separately there.
      const ending =
        to.kind === "library"
          ? cloud.spaces
              .filter((sp) => isShare(sp) && sp.path !== "")
              .filter((sp) =>
                entries.some((en) => {
                  const rel = relPathIn(cloud.root, en.path);
                  if (rel === null) return false;
                  const at = (en.kind === "dir" ? rel : documentStem(rel)).toLowerCase();
                  const item = sp.path.toLowerCase();
                  return item === at || (en.kind === "dir" && item.startsWith(`${at}/`));
                }),
              )
              .map((sp) => `“${sp.name}”`)
          : [];
      if (gains.size === 0 && ending.length === 0) return true;
      const sees = gains.size > 0 ? `${[...gains][0]} will be able to open ${one ? "it" : "them"}.` : "";
      const ends =
        ending.length === 0
          ? ""
          : ending.length === 1
            ? ` ${ending[0]} stops being shared on its own.`
            : ` ${ending.slice(0, -1).join(", ")} and ${ending[ending.length - 1]} stop being shared on their own.`;
      return askUser({
        title: `Move ${what} to ${to.kind === "library" ? "Library" : to.kind === "mine" ? "My files" : `“${to.space.name}”`}?`,
        body: `${sees}${ends}`.trim(),
        confirm: "Move",
      });
    },
    [askUser],
  );

  // Something shared with this person, which is not theirs to move, copied
  // into their own files: an ordinary note or folder there, shared with
  // nobody, under the first of its names that is free.
  const copyToMine = useCallback(
    async (path: string, kind: "file" | "dir") => {
      const cloud = cloudForRootRef.current;
      if (!cloud) return;
      const mine = cloud.spaces.find((sp) => sp.kind === "private");
      const dir = `${cloud.root}/${mine?.path || MY_FILES_DIR}`;
      const name = basename(path);
      const [stem, ext] = kind === "dir" ? [name, ""] : [basename(documentStem(path)), name.slice(basename(documentStem(path)).length)];
      try {
        let to = "";
        for (let n = 1; !to; n++) {
          const candidate = `${dir}/${n === 1 ? stem : `${stem} ${n}`}`;
          const taken = await Promise.all(
            (kind === "dir" ? [candidate] : [`${candidate}.md`, `${candidate}.html`]).map((p) =>
              backend.documents.exists(p).catch(() => false),
            ),
          );
          if (!taken.some(Boolean)) to = `${candidate}${ext}`;
        }
        await backend.documents.copy(path, to, kind);
        setTreeRefreshToken((t) => t + 1);
        pushToast("info", `Copied to My files as “${kind === "dir" ? basename(to) : basename(documentStem(to))}”.`, {
          label: kind === "dir" ? "Show" : "Open",
          run: () => (kind === "dir" ? setRevealRequest({ path: to, kind: "dir" }) : void openTab(to)),
        });
      } catch (e) {
        pushToast("warn", errText(e));
      }
    },
    [pushToast, openTab],
  );

  /* ---------- File clipboard (sidebar Cut/Copy/Paste) ---------- */

  // Local mirror of the backend clipboard, for the UI only: enabling Paste
  // and dimming rows a Cut is about to move. The backend copy is the truth —
  // paste re-reads it — so a stale mirror can't misfile anything.
  // Read again whenever the window comes forward: files copied in Finder
  // since then tell nobody, and enable Paste.
  const [fileClipboard, setFileClipboard] = useState<FileClipboardPayload | null>(null);
  useEffect(() => {
    const read = () =>
      void backend.fileClipboard
        .get()
        .then(setFileClipboard)
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    const unsubscribe = backend.fileClipboard.onChange(setFileClipboard);
    return () => {
      window.removeEventListener("focus", read);
      unsubscribe();
    };
  }, []);

  // Cut/Copy: park the selection on the app-wide clipboard. The files aren't
  // touched until paste (a cut that's never pasted moves nothing).
  const copyEntries = useCallback(async (entries: SidebarSelection[], cut: boolean) => {
    const items = pruneNestedSelection(entries);
    if (items.length === 0) return;
    try {
      await backend.fileClipboard.set(items, cut);
    } catch (e) {
      console.error("file clipboard set failed", e);
    }
  }, []);

  // Files from another app — copied in Finder, or dropped from it — come in
  // as copies, documents only: a document with its parts, as Copy takes it,
  // and a folder holding just its documents. One notice says what was left
  // out, and the documents that came are selected.
  const bringIn = useCallback(
    async (items: FileClipboardPayload["items"], destDir: string) => {
      const local = backend.localFiles;
      if (!local) return;
      // Nothing is made straight under a connected workspace's Shared with
      // me: nobody shared what is put there, so it would be in no section.
      const cloud = cloudForRootRef.current;
      if (cloud && relPathIn(cloud.root, destDir)?.toLowerCase() === SHARED_DIR.toLowerCase()) {
        destDir = libraryDirOf(cloud.root);
      }
      // Markdown chosen with its html beside it: the html is its rendition,
      // and comes with it.
      const markdownStems = new Set(items.filter((i) => i.kind === "file" && MD_EXT_RE.test(i.path)).map((i) => stemOf(i.path)));
      const pasted: SidebarSelection[] = [];
      const leftOut: string[] = [];
      let documents = 0;
      let failed = false;
      for (const item of items) {
        const name = basename(item.path);
        if (item.kind === "dir") {
          if (destDir === item.path || destDir.startsWith(item.path + "/")) {
            window.alert(`Can't copy "${name}" into itself`);
            failed = true;
            continue;
          }
          const to = await uniquePastePath(destDir, name, "dir");
          let brought: BroughtIn;
          try {
            brought = await local.bringFolder(item.path, to);
          } catch (e) {
            window.alert(`Could not copy ${name}\n${e}`);
            failed = true;
            continue;
          }
          documents += brought.documents;
          leftOut.push(...brought.leftOut);
          if (brought.documents > 0) pasted.push({ path: to, kind: "dir" });
          continue;
        }
        // A document's comments and its view come with it; alone they are nobody's.
        if (isDocumentPart(name)) continue;
        if (!MD_EXT_RE.test(name) && !HTML_EXT_RE.test(name)) {
          leftOut.push(name);
          continue;
        }
        if (HTML_EXT_RE.test(name) && markdownStems.has(stemOf(item.path))) continue;
        const to = await uniquePastePath(destDir, name, "file");
        let left: LeftBehind[];
        try {
          left = await backend.documents.copy(item.path, to, "file");
        } catch (e) {
          window.alert(`Could not copy ${name}\n${e}`);
          failed = true;
          continue;
        }
        for (const l of left) {
          window.alert(`Copied ${name} but not its ${PART_LABEL[l.part]}.\n${l.error}`);
        }
        documents += 1;
        pasted.push({ path: to, kind: "file" });
      }
      if (documents > 0) setTreeRefreshToken((t) => t + 1);
      if (pasted.length > 0) selectSidebarEntries(pasted);
      const notice = failed && documents === 0 ? null : broughtInNotice(documents, leftOut);
      if (notice) pushToast("info", notice);
    },
    [selectSidebarEntries, pushToast],
  );

  // Paste into `destDir`: copy → duplicate on disk (companions ride along,
  // like delete/move); cut → a real move through movePath, which repoints
  // tabs and watchers. Collisions get a fresh "name copy.md"-style
  // target instead of a prompt, so paste never clobbers.
  const pasteEntries = useCallback(
    async (destDir: string) => {
      let clip: FileClipboardPayload | null = null;
      try {
        clip = await backend.fileClipboard.get();
      } catch {
        return;
      }
      if (!clip || clip.items.length === 0) return;
      if (clip.elsewhere) return bringIn(clip.items, destDir);
      // A cut is a move, and a move can change who sees what.
      if (clip.cut) {
        const leaving = clip.items.filter((item) => dirname(item.path) !== destDir);
        if (!(await confirmMove(leaving, destDir))) return;
      }
      const pasted: SidebarSelection[] = [];
      let copiedAny = false;
      for (const item of clip.items) {
        const name = basename(item.path);
        if (
          item.kind === "dir" &&
          (destDir === item.path || destDir.startsWith(item.path + "/"))
        ) {
          window.alert(
            `Can't ${clip.cut ? "move" : "copy"} "${name}" into itself`,
          );
          continue;
        }
        if (clip.cut) {
          if (dirname(item.path) === destDir) continue; // cut+paste in place: nothing to move
          const to = await uniquePastePath(destDir, name, item.kind);
          const err = await movePath(item.path, to, item.kind);
          if (err) {
            window.alert(`Could not move ${name}\n${err}`);
            continue;
          }
          pasted.push({ path: to, kind: item.kind });
        } else {
          const to = await uniquePastePath(destDir, name, item.kind);
          // The document's html rendition and comments are copied with it,
          // as delete and move take them along.
          let left: LeftBehind[];
          try {
            left = await backend.documents.copy(item.path, to, item.kind);
          } catch (e) {
            window.alert(`Could not copy ${name}\n${e}`);
            continue;
          }
          copiedAny = true;
          for (const l of left) {
            window.alert(`Copied ${name} but not its ${PART_LABEL[l.part]}.\n${l.error}`);
          }
          pasted.push({ path: to, kind: item.kind });
        }
      }
      if (clip.cut && pasted.length > 0) {
        // A cut is consumed by its paste (VS Code): a second ⌘V must not try
        // to move files that already left.
        backend.fileClipboard.clear().catch(() => {});
      }
      if (copiedAny) setTreeRefreshToken((t) => t + 1); // moves refresh on their own
      if (pasted.length > 0) selectSidebarEntries(pasted);
    },
    [movePath, selectSidebarEntries, confirmMove, bringIn],
  );

  // Trash a whole selection, outermost entries only — deleting a folder
  // already takes its selected children with it.
  // Deleting something shared is not a trip to the Trash: whoever keeps it
  // deletes it for everyone it is shared with — it is kept thirty days —
  // and anyone else leaves it. Each is asked first, naming who loses it.
  // Resolves to whether it went. The iPhone asks in the same words
  // (`Sections.deleteQuestion`, `ShareWords`, ios/DoklinKit) — change both.
  const deleteShare = useCallback(
    async (space: CloudSpace, inside?: string): Promise<boolean> => {
      const cloud = cloudForRootRef.current;
      const shares = backend.shares;
      if (!cloud || !shares) return false;
      const others = [...new Set([...space.members, ...space.above])].filter((m) => m !== cloud.meId).length;
      const people = others === 0 ? "" : ` and from those of the ${others === 1 ? "other person" : `${others} other people`} who can open it`;
      const sure = space.placed
        ? await askUser({
            title: inside ? `“${space.name}” in “${inside}” is shared. Delete it for everyone?` : `Delete “${space.name}” for everyone?`,
            body: `It is removed from your devices${people}. It stays in Recently deleted for 30 days, where it can be restored with its people and its history.`,
            confirm: "Delete for everyone",
          })
        : await askUser({
            title: `Leave “${space.name}”?`,
            body: `It is removed from this ${backend.device} and your other devices. The others keep theirs.`,
            confirm: "Leave",
          });
      if (!sure) return false;
      try {
        const at = `${cloud.root}/${space.path}`;
        if (pathRef.current && (pathRef.current.startsWith(`${at}/`) || documentStem(pathRef.current) === at)) {
          await flushPendingAutosave();
          await flushSidecarWrite();
        }
        givenUpRef.current.add(at);
        if (!space.placed) {
          if (!cloud.meId) throw new Error(`This ${backend.device} does not know who you are here yet — try again in a moment.`);
          await shares.shareMember(cloud.root, space.id, cloud.meId, false);
          return true;
        }
        await shares.shareDelete(cloud.root, space.id);
        // Deleted for everyone is the one delete with no Trash behind it:
        // the way back is offered at once, and stays in Recently deleted.
        // The iPhone says the same of a private library
        // (`LibraryWords.deleted`, ios/DoklinKit — change both).
        pushToast("done", `“${space.name}” is deleted for everyone, and kept for 30 days.`, {
          label: "Restore",
          run: () =>
            void shares.shareRestore(cloud.root, space.id).then(
              () => setTreeRefreshToken((t) => t + 1),
              (e) => pushToast("warn", errText(e)),
            ),
        });
        return true;
      } catch (e) {
        pushToast("warn", errText(e));
        return false;
      }
    },
    [askUser, pushToast, flushPendingAutosave, flushSidecarWrite],
  );

  // *New private library…*, from the File menu, the workspace's menu or
  // Library's heading. Where one cannot be made, the menus do not offer it;
  // the File menu always does, so asking there says why.
  const openNewLibrary = useCallback(() => {
    const cloud = cloudForRootRef.current;
    if (!cloud || !backend.shares || !backend.access) {
      pushToast("info", "A private library is made in a workspace that syncs. Open one, or connect this folder first.");
      return;
    }
    if (!mayMakeLibrary(cloud)) {
      pushToast("info", libraryNeedsWorker(cloud));
      return;
    }
    setLibraryDialog({ kind: "new" });
  }, [pushToast]);
  useEffect(() => backend.windows?.onNewLibrary(openNewLibrary), [openNewLibrary]);

  // A private library renamed on its heading, for everyone in it: the
  // sentence that refuses the name, or null.
  const renameLibrary = useCallback(async (id: string, name: string): Promise<string | null> => {
    const cloud = cloudForRootRef.current;
    const shares = backend.shares;
    if (!cloud || !shares) return "This workspace is not connected any more.";
    try {
      await shares.libraryRename(cloud.root, id, name);
      setTreeRefreshToken((t) => t + 1);
      return null;
    } catch (e) {
      return errText(e);
    }
  }, []);

  // *Take over* on a private library left with nobody: the superadmin is
  // its one person from now on, and whom it is for next is theirs to say.
  const takeOverLibrary = useCallback(
    async (library: CloudUnowned) => {
      const cloud = cloudForRootRef.current;
      const shares = backend.shares;
      if (!cloud || !shares) return;
      try {
        await shares.libraryAdopt(cloud.root, library.id);
      } finally {
        // Taken or not, the list is what the domain now says.
        setUnownedToken((t) => t + 1);
      }
      setTreeRefreshToken((t) => t + 1);
      // The iPhone's words too (`LibraryWords.takenOver`, ios/DoklinKit —
      // change both).
      pushToast("done", `“${library.name}” is back, and you are the one person in it.`, {
        label: "Add people",
        run: () => setLibraryDialog({ kind: "people", id: library.id }),
      });
    },
    [pushToast],
  );

  const deleteEntries = useCallback(
    async (entries: SidebarSelection[]) => {
      const cloud = cloudForRootRef.current;
      const relOf = (path: string) => (cloud ? relPathIn(cloud.root, path) : null);
      // Something shared goes its own way; and a folder that holds something
      // shared is not trashed around it — each is deleted for everyone
      // first, or the folder stays.
      const plain: SidebarSelection[] = [];
      for (const en of pruneNestedSelection(entries)) {
        const rel = relOf(en.path);
        const own = rel === null ? null : shareAt(cloud, rel, en.kind === "dir");
        if (own) {
          await deleteShare(own);
          continue;
        }
        const held =
          rel === null || en.kind !== "dir" || !cloud
            ? []
            : cloud.spaces.filter((sp) => isShare(sp) && sp.path.toLowerCase().startsWith(`${rel.toLowerCase()}/`));
        // The outermost of them: what is shared from inside one goes with it.
        const outermost = held.filter((sp) => !held.some((o) => o !== sp && sp.path.toLowerCase().startsWith(`${o.path.toLowerCase()}/`)));
        let kept = false;
        for (const sp of outermost) {
          if (!(await deleteShare(sp, basename(en.path)))) kept = true;
        }
        if (!kept) plain.push(en);
      }
      const outer = plain;
      if (outer.length === 0) return;
      // Where a delete cannot be taken back, it is asked first.
      if (!backend.documents.removeUndoes) {
        const [first] = outer;
        const one = outer.length === 1;
        const name = first.kind === "file" ? basename(first.path).replace(/\.(md|markdown|mdown|mkd|html)$/i, "") : basename(first.path);
        const going = outer.flatMap((en) => pagesGoing(cloud, en.path, en.kind));
        const pagesLine = pagesGoingLine(cloud, going, false, !one);
        const sure = await askUser({
          title: one ? `Delete “${name}”?` : `Delete ${outer.length} items?`,
          body: `${
            !one ? "They are" : first.kind === "dir" ? "The folder and everything in it are" : "It is"
          } deleted for everyone who can open ${one ? "it" : "them"}, and this ${backend.device} can’t bring ${
            one ? "it" : "them"
          } back.${pagesLine ? ` ${pagesLine}` : ""}`,
          confirm: "Delete",
        });
        if (!sure) return;
      }
      for (const s of outer) await deleteEntry(s.path, s.kind);
    },
    [deleteEntry, askUser, deleteShare],
  );

  useEffect(() => {
    (async () => {
      if (backend.untitled) untitledDir = await backend.untitled.dir();

      // Ask the backend who we are and what to open (the window label is the
      // authority). A spawned window initializes from its stashed file/folder
      // or its saved tabs, and skips the stored-session restore and
      // pending-open consumption — those belong to the main window.
      const init = backend.windows ? await backend.windows.init() : ONLY_WINDOW;
      // ONE-TIME (`fromLibraryLayout`): the folders whose `Private` and
      // `Restricted` were renamed as the app started. What is stored about
      // paths in them follows before any of it is read; every window asks,
      // and a path already moved stays as it is.
      const renamed = (await backend.sync?.layoutMoved().catch(() => [])) ?? [];
      for (const root of renamed) moveStoredPathsFromLibrary(root);
      const fromBefore = (path: string) => renamed.reduce((p, root) => fromLibrary(root)(p), path);
      if (!init.isMain) {
        isMainWindow = false;
        if (init.restored) {
          // A window brought back by quit-time session restore: re-adopt its
          // folder and rebuild its tabs directly — restoring isn't an "open"
          // (openTab/setWorkspace would activate each tab in turn and force the
          // sidebar open). Unreadable paths stay visible as ghost tabs and
          // untitled notes come back unsaved, same as the main window's restore.
          if (init.folder) setWorkspaceRoot(init.folder);
          const restored = await rebuildTabs(sanitizeTabs(init.tabs).map((t) => ({ ...t, path: fromBefore(t.path) })));
          if (restored.length > 0) {
            const active =
              restored.find((t) => t.id === init.activeId) ?? restored[restored.length - 1];
            tabsRef.current = restored;
            activeIdRef.current = active.id;
            setTabs(restored);
            setActiveId(active.id);
            await loadActiveContent(active);
          }
        } else {
          if (init.folder) setWorkspace(init.folder);
          if (init.file) await openTab(init.file);
        }
        setReady(true);
        return;
      }

      // Which workspace are we opening? A CLI / Finder folder launch
      // (pendingFolder) targets that folder; a backend that is for one
      // workspace opens that one; otherwise reopen the last-active
      // workspace. Tabs are keyed by workspace, so we restore ONLY the target
      // directory's own tabs — a different directory's tabs never leak in.
      // (Files never arrive as a pending folder: an externally opened file
      // always gets its own spawned window, so it can't attach to this session.)
      const pendingFolder = (await backend.windows?.pendingFolder()) ?? null;
      const all = readAllSessions();
      const targetRoot = pendingFolder ?? backend.home ?? all.lastRoot;
      // Adopt the target root into the module mirror BEFORE any
      // writeStoredSession below, so re-persisting keys tabs under the right
      // folder rather than wiping the map.
      sessionWorkspaceRoot = targetRoot;

      // Restore that folder's persisted tabs. A file tab whose path no longer
      // reads is kept as a visible "ghost" (missing) tab rather than silently
      // dropped — the disk may just be unmounted, and the user decides whether
      // to close it. An untitled note comes back unsaved, with its text.
      const session = all.sessions[sessionKeyFor(targetRoot)] ?? {
        tabs: [],
        activeId: null,
      };
      const restored = await rebuildTabs(session.tabs);

      // Then every untitled note that no window has open. Normally there are
      // none — a note's buffer is deleted with its tab — but one outlives its
      // tab when the app dies between the two, when this launch opens a
      // different folder than the one the note was last seen in, or when a
      // session is lost. It is still unsaved work, so it is opened here
      // rather than left where nothing shows it. (Its tab id is its buffer's
      // name, so a note that was the active tab is the active tab again.)
      const orphans = backend.untitled
        ? await backend.untitled.orphans(restored.filter(isUntitled).map((t) => t.path)).catch((e) => {
            console.error("orphaned untitled failed", e);
            return [] as string[];
          })
        : [];
      for (const path of orphans) {
        const note = await restoreUntitled(basename(path).replace(MD_EXT_RE, ""), path);
        if (note && !restored.some((t) => t.id === note.id)) restored.push(note);
      }

      if (restored.length > 0) {
        const activeId =
          session.activeId && restored.some((t) => t.id === session.activeId)
            ? session.activeId
            : restored[restored.length - 1].id;
        tabsRef.current = restored;
        activeIdRef.current = activeId;
        setTabs(restored);
        setActiveId(activeId);
        writeStoredSession(restored, activeId);
        const active = restored.find((t) => t.id === activeId);
        if (active) await loadActiveContent(active);
        // Reinstate the persisted split, when its tab survived the restore.
        const sp = session.split ?? null;
        if (sp && restored.some((t) => t.id === sp.tabId)) {
          if (sp.tabId === activeId) {
            await splitSameDocRef.current(sp.side, sp.view);
          } else {
            await openInPaneRef.current(sp.tabId, sp.side, sp.view);
          }
        }
      }
      // Nothing to restore → no tab open (welcome screen).

      if (pendingFolder) {
        setWorkspace(pendingFolder);
      } else if (targetRoot) {
        // Reopen the last workspace — via setWorkspaceRoot, not setWorkspace:
        // restoring shouldn't force the sidebar open (its state is persisted
        // separately). A root that doesn't read right now
        // stays in the stored session (see sessionWorkspaceRoot) but isn't
        // shown, so an unmounted drive self-heals on a later launch.
        const exists = await backend.documents.exists(targetRoot).catch(() => false);
        if (exists) setWorkspaceRoot(targetRoot);
      }
      setReady(true);
    })();
  }, [openTab, setWorkspace, loadActiveContent, rebuildTabs]);

  // Report this window's content (workspace folder + tabs + active tab) to the
  // backend whenever it changes, so folder opens and the in-app "open in new
  // window" actions can focus the window that already shows a path instead of
  // opening a duplicate, and so the backend's persisted session (session.json)
  // can respawn this window after a quit — untitled notes included. (External
  // file opens always spawn a new window and never consult this registry.)
  //
  // Not before the window is ready: until then the registry holds what this
  // window is ABOUT to restore, and that is what keeps another window from
  // taking its untitled notes for ones nobody has open. And keyed on the
  // serialized report, so the tab state that isn't part of it — a note's title
  // changing as it is typed — doesn't cross the bridge on every keystroke.
  const windowReport = useMemo(
    () => JSON.stringify({ folder: workspaceRoot, tabs: tabs.map(toStoredTab), activeId }),
    [workspaceRoot, tabs, activeId],
  );
  useEffect(() => {
    if (ready) backend.windows?.report(JSON.parse(windowReport));
  }, [ready, windowReport]);

  useEffect(() => {
    return backend.documents.onChange((change: DocumentChange) => {
      const { path, part } = change;
      // A note's view written, made or removed: read again, and drawn so
      // wherever the note is shown. Its text and comments are as they were.
      if (part === "view") {
        backend.documents.view(path).then(
          (text) => rememberView(path, text),
          (e) => console.error("view read failed", path, e),
        );
        return;
      }
      // The split pane's document changed somewhere else: refresh that pane.
      // It is never the active document (a same-document split has no record
      // and falls through to the active branches below).
      const sd = splitRef.current?.doc;
      if (sd && path === sd.path) {
        if (change.part === "note") {
          const tabId = splitRef.current?.tabId;
          if (tabId) void takeNoteRef.current(tabId, change.note);
        } else if (part === "text") {
          void (async () => {
            try {
              const r = await backend.documents.read(sd.path);
              const cur = splitRef.current;
              if (!cur?.doc || cur.doc.path !== sd.path) return;
              captureCompanionScroll(); // the pane's editor remounts on new content
              companionMdRef.current = { md: "", baseline: "", baselined: false };
              bumpEditorSeq(cur.tabId);
              const htmlOnly = cur.doc.kind === "file" && isHtmlPath(cur.doc.path);
              const { meta } = await readEntityMeta(sd.path);
              const fm = splitFrontmatter(htmlOnly ? "" : r.text);
              const full = htmlOnly ? "" : expandMarkdown(fm.body, meta.mthreads).md;
              setSplitState({
                ...cur,
                doc: {
                  ...cur.doc,
                  missing: false,
                  head: htmlOnly ? cur.doc.head : fm.head,
                  contents: full,
                  metaLinks: meta.links,
                  metaPeople: meta.people,
                  snapshot: htmlOnly ? null : r.rev,
                  htmlContent: htmlOnly ? r.text : cur.doc.htmlContent,
                  dirty: false,
                  conflict: null,
                },
              });
            } catch {
              // mid-rewrite; the next change covers it
            }
          })();
        } else if (change.part === "rendition") {
          // The pane's note's page was written, came or went: its toggle
          // follows, and a pane on the page that went shows the note.
          const rendition = change.rendition;
          void (async () => {
            let html: string | null = null;
            if (rendition !== null && splitRef.current?.view === "html") {
              try {
                html = (await backend.documents.read(rendition)).text;
              } catch {
                return; // mid-rewrite; the next change covers it
              }
            }
            const cur = splitRef.current;
            if (!cur?.doc || cur.doc.path !== sd.path) return;
            const toNote = rendition === null && cur.view === "html";
            if (toNote) {
              viewPrefsRef.current.set(cur.doc.path, "md");
              companionMdRef.current = { md: "", baseline: "", baselined: false };
            }
            setSplitState({
              ...cur,
              view: toNote ? "md" : cur.view,
              doc: {
                ...cur.doc,
                htmlPath: rendition,
                hasHtml: rendition !== null,
                htmlContent: toNote || cur.view !== "html" ? null : (html ?? cur.doc.htmlContent),
              },
            });
          })();
        } else {
          // The pane entity's META changed (sync delivered a teammate's
          // thread or reply): refresh the pane's threads and re-expand its
          // markdown.
          void (async () => {
            try {
              const { meta, metaExists } = await readEntityMeta(sd.path);
              const cur = splitRef.current;
              if (!cur?.doc || cur.doc.path !== sd.path) return;
              const htmlOnly = cur.doc.kind === "file" && isHtmlPath(cur.doc.path);
              let contents = cur.doc.contents;
              let ids = new Set<string>();
              if (!htmlOnly) {
                const r = await backend.documents.read(sd.path);
                const body = splitFrontmatter(r.text).body;
                ids = markerIds(body);
                contents = expandMarkdown(body, meta.mthreads).md;
                if (contents !== cur.doc.contents) {
                  captureCompanionScroll();
                  companionMdRef.current = { md: "", baseline: "", baselined: false };
                  bumpEditorSeq(cur.tabId);
                }
              }
              setSplitState({
                ...cur,
                doc: {
                  ...cur.doc,
                  contents,
                  threads: meta.hthreads,
                  sidecarExists: metaExists,
                  mdThreads: meta.mthreads.filter((t) => ids.has(t.id)),
                  mdOrphans: meta.mthreads.filter((t) => !ids.has(t.id)),
                  metaLinks: meta.links,
                  metaPeople: meta.people,
                  metaForeign: meta.foreign,
                },
              });
            } catch {
              // mid-rewrite; the next change covers it
            }
          })();
        }
        return;
      }
      const activeDocPath = pathRef.current ?? htmlPathRef.current;
      if (activeDocPath === null || path !== activeDocPath) return;
      // A note came beside the page on screen: the tab is the note's now.
      if (change.part === "note") {
        const tabId = activeIdRef.current;
        if (tabId) void takeNoteRef.current(tabId, change.note);
        return;
      }
      // The active entity's META changed (cloud sync delivered a teammate's
      // thread, another window wrote): fold it in — unless a local write is
      // pending, which would clobber a comment mid-typing; that write lands
      // in a moment and last-write-wins. Html threads land on the rail;
      // markdown thread bodies land IN PLACE on the open editor's marks
      // (three-way against the last saved state, so a reply typed here while
      // the change was in flight survives).
      if (part === "meta") {
        if (sidecarWriteTimerRef.current != null) return;
        void (async () => {
          try {
            const text = await backend.documents.meta(activeDocPath);
            if (text === null) return; // mid-rewrite; the next change covers it
            const meta = parseEntityMeta(text);
            htmlSidecarExistsRef.current = true;
            applyHtmlThreads(meta.hthreads);
            // Table widths adopt the incoming set for the NEXT open, but the
            // mounted editor is left alone: re-laying out a table under the
            // reader (possibly mid-drag) to match another device is worse
            // than the columns being one session out of date. Taking the
            // records now also means our next meta write echoes them back
            // rather than resurrecting what we loaded.
            adoptTableWidths(meta.tcols);
            adoptLinkRecords(meta.links);
            adoptPersonRecords(meta.people);
            metaForeignRef.current = meta.foreign;
            if (pathRef.current) {
              const ids = markerIds(currentMarkdownRef.current);
              const theirs = meta.mthreads.filter((t) => ids.has(t.id));
              const mine = extractMarkdown(splitLinkRecords(currentMarkdownRef.current).md).mthreads;
              const mergedLive = mergeMdThreads(mdThreadsRef.current, mine, theirs);
              mdThreadsRef.current = mergedLive;
              editorRef.current?.refreshThreadBodies(
                new Map(mergedLive.map((t) => [t.id, t.comments])),
              );
              const orphans = meta.mthreads.filter((t) => !ids.has(t.id));
              mdOrphansRef.current = orphans;
              setMdOrphans(orphans);
            } else {
              mdOrphansRef.current = meta.mthreads;
              setMdOrphans([]);
            }
          } catch {
            // mid-rewrite; the next change covers it
          }
        })();
        return;
      }
      // The note's page was written (regenerated by an AI tool, say), came,
      // or went. The toggle follows it; what shows the page shows it anew,
      // or, once it went, the note. The markdown editor — and its
      // dirty/conflict flow — is untouched.
      if (change.part === "rendition") {
        const rendition = change.rendition;
        htmlPathRef.current = rendition;
        setHasHtml(rendition !== null);
        if (rendition === null) {
          setHtmlContent(null);
          const sp = splitRef.current;
          if (sp && !sp.doc && sp.tabId === activeIdRef.current && sp.view === "html") {
            // The other pane showed the page: it mirrors the note instead.
            setMirror((m) => ({ content: currentMarkdownRef.current, seq: m.seq + 1 }));
            setSplitState({ ...sp, view: "md" });
          }
          if (docViewRef.current === "html") {
            const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
            if (tab) viewPrefsRef.current.set(tab.path, "md");
            applyDocView("md");
            restoreActiveScroll();
          }
          return;
        }
        void (async () => {
          try {
            const r = await backend.documents.read(rendition);
            if (htmlPathRef.current === rendition) setHtmlContent(r.text);
          } catch {
            // mid-rewrite; the next change covers it
          }
        })();
        return;
      }
      // The text of a document that is html alone: re-render it.
      if (pathRef.current === null) {
        const htmlPath = htmlPathRef.current;
        if (!htmlPath) return;
        void (async () => {
          try {
            const r = await backend.documents.read(htmlPath);
            setHtmlContent(r.text);
          } catch {
            // mid-rewrite; the next change covers it
          }
        })();
        return;
      }
      // The active document's text changed somewhere else. A change to the
      // frontmatter block alone — an agent tagged the note, a teammate's Mac
      // synced one — leaves the body exactly as we last saved it, so there is
      // nothing to reload: adopt the new block, take the new rev, and leave
      // the editor and its caret alone. Only a body change from outside still
      // goes through reload / conflict.
      void (async () => {
        const target = path;
        let r: DocumentText;
        try {
          r = await backend.documents.read(target);
        } catch {
          return; // mid-rewrite; the next change covers it
        }
        if (pathRef.current !== target) return;
        const fm = splitFrontmatter(r.text);
        if (fm.body === lastDiskMdRef.current) {
          adoptFrontmatter(r.text);
          snapshotRef.current = r.rev;
          return;
        }
        // Nor is there anything to reload when what is there now reads in
        // as the text this editor last saved: the same words, and links to
        // the same documents, written where those are now. A rename does
        // that to every note that links to what moved (`Documents.relink`),
        // this one included, and the editor shows its links there by
        // itself. So the file is taken as the one typed over, and what is
        // typed since stays unsaved text and no conflict.
        if (baselineCapturedRef.current) {
          const { meta } = await readEntityMeta(target);
          if (pathRef.current !== target) return;
          const disk = { markdown: expandMarkdown(fm.body, meta.mthreads).md, links: meta.links, people: meta.people };
          if (editorRef.current?.readsAs(disk, lastSavedRef.current)) {
            adoptFrontmatter(r.text);
            snapshotRef.current = r.rev;
            lastDiskMdRef.current = fm.body;
            adoptLinkRecords(meta.links);
            adoptPersonRecords(meta.people);
            // A save that went out over the file as it was before is why a
            // conflict is showing: there is none.
            if (conflictRef.current) {
              setConflict(null);
              if (currentMarkdownRef.current !== lastSavedRef.current) scheduleAutosave();
            }
            return;
          }
        }
        if (dirtyRef.current || conflictRef.current) {
          setConflict({ theirs: r.rev });
        } else {
          await reloadFromDisk();
        }
      })();
    });
  }, [
    rememberView,
    reloadFromDisk,
    scheduleAutosave,
    applyHtmlThreads,
    adoptTableWidths,
    adoptLinkRecords,
    adoptPersonRecords,
    captureCompanionScroll,
    bumpEditorSeq,
    setSplitState,
    readEntityMeta,
    adoptFrontmatter,
    applyDocView,
    restoreActiveScroll,
  ]);


  // Closing the window. Two things have to happen before it goes.
  //
  // Its untitled notes are settled — if this window is not coming back. The
  // main window always does: the next launch restores its tabs, notes and
  // all, so closing it asks nothing. Any other window is gone for good once
  // closed (only a quit keeps it for the next launch), so each of its notes
  // closes the way a tab does — asking about the ones with text — and a
  // Cancel keeps the window open.
  //
  // Then the flush: type-then-close within the autosave debounce would lose
  // the last keystrokes if the window went before the fire-and-forget
  // save resolved. Intercept the close, await the pending write, then
  // destroy the window for real. A second close request while the flush is in
  // flight is let through untouched — the escape hatch if the write ever
  // hangs; one that arrives while a question is up is simply held.
  const closingRef = useRef<"asking" | "flushing" | null>(null);
  useEffect(() => {
    const win = backend.windows;
    if (!win) return;
    return win.onCloseRequested(async (event) => {
      if (closingRef.current === "flushing") return;
      event.preventDefault();
      if (closingRef.current === "asking") return;
      if (!isMainWindow) {
        closingRef.current = "asking";
        for (const note of tabsRef.current.filter(isUntitled)) {
          if (!(await closeTab(note.id))) {
            closingRef.current = null;
            return;
          }
        }
      }
      closingRef.current = "flushing";
      try {
        await Promise.all([flushPendingAutosave(), flushSidecarWrite()]);
      } finally {
        win.destroy();
      }
    });
  }, [closeTab, flushPendingAutosave, flushSidecarWrite]);

  // The close-requested flush above never fires on a quit, which closes no
  // window: the backend asks every window to flush instead, and goes once
  // each has (or after about a second). Quitting asks nothing about untitled
  // notes: with their buffers flushed here and their tabs in the session, the
  // next launch brings each one back as it was — unsaved.
  useEffect(
    () => backend.windows?.onQuit(() => Promise.all([flushPendingAutosave(), flushSidecarWrite()])),
    [flushPendingAutosave, flushSidecarWrite],
  );

  // Where the page itself can go with no window to ask first, the same
  // flush is handed over whenever it may be about to. Both writes are begun
  // before either is waited for: the backend has them by the time this
  // returns.
  useEffect(
    () => backend.leaving?.onLeave(() => Promise.all([flushPendingAutosave(), flushSidecarWrite()])),
    [flushPendingAutosave, flushSidecarWrite],
  );


  // An untitled note is unsaved for as long as it has a title or text: keep
  // its tab saying so as the text changes. A restore reads it back out of the
  // buffer and the kept title, so this is tab state only.
  const syncUntitledTab = useCallback((md: string) => {
    const id = activeIdRef.current;
    const tab = tabsRef.current.find((t) => t.id === id);
    if (tab?.kind !== "untitled") return;
    const unsaved = tab.title !== "" || noteHasText(md);
    if (tab.unsaved === unsaved) return;
    const next = tabsRef.current.map(
      (t): Tab => (t.id === id && t.kind === "untitled" ? { ...t, unsaved } : t),
    );
    tabsRef.current = next;
    setTabs(next);
  }, []);

  // A change from the focused pane's editor — the instance keyed `editorKey`.
  // Only the instance the machinery was loaded for is listened to: an editor
  // on its way out (its tab left, or a reload about to replace it) can still
  // report, and what it holds must not become the incoming document's
  // baseline, content or title. A load bumps the tab's seq, and from then on
  // only the editor made for it has the matching key.
  const onMarkdownChange = useCallback(
    (editorKey: string, md: string) => {
      const loaded = loadedIdRef.current;
      if (
        loaded === null ||
        editorKey !== `${loaded}:${editorSeqRef.current.get(loaded) ?? 0}`
      ) {
        return;
      }
      currentMarkdownRef.current = md;
      syncUntitledTab(md);
      // The first onChange after a (re)mount is the editor's own mount-time
      // serialization of the loaded doc (Editor emits it explicitly). Re-baseline
      // on it so Milkdown's markdown normalization alone never counts as an edit.
      if (!baselineCapturedRef.current) {
        lastSavedRef.current = md;
        baselineCapturedRef.current = true;
        return;
      }
      const changed = md !== lastSavedRef.current;
      setDirty(changed);
      if (changed) scheduleAutosave();
    },
    [scheduleAutosave, syncUntitledTab],
  );

  // The focused editor showed its links where their files are now (a rename
  // while the note is open). With nothing unsaved that is the note's new
  // baseline: there is nothing to save until the person edits. With unsaved
  // text it goes with it, and must never become the baseline, or that text
  // would read as saved. The editor brought this copy up to date first.
  const onActiveRelinked = useCallback(
    (editorKey: string, md: string) => {
      const loaded = loadedIdRef.current;
      if (loaded === null || editorKey !== `${loaded}:${editorSeqRef.current.get(loaded) ?? 0}`) return;
      if (!baselineCapturedRef.current) return;
      const clean = currentMarkdownRef.current === lastSavedRef.current;
      currentMarkdownRef.current = md;
      if (clean) {
        lastSavedRef.current = md;
        return;
      }
      setDirty(true);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  // The focused editor's table columns were resized (or a header edit moved a
  // record to a new id — see tableWidths.ts). Widths never reach the markdown,
  // so this is their only save path: straight into the entity meta, on the
  // same debounce the comment rail uses. The document is NOT marked dirty —
  // its text is byte-for-byte what it was.
  const onTableWidthsChange = useCallback(
    (records: TableCols[]) => {
      if (tableWidthsKey(records) === tableWidthsKey(tableWidthsRef.current)) return;
      adoptTableWidths(records);
      scheduleSidecarWrite();
    },
    [adoptTableWidths, scheduleSidecarWrite],
  );

  // ⌘S. Files autosave continuously, so for one it only lands a pending
  // write; an untitled note is the one thing ⌘S actually saves.
  const handleSave = useCallback(() => {
    const active = tabsRef.current.find((t) => t.id === activeIdRef.current);
    if (!active) return;
    if (active.kind === "untitled") void saveUntitled();
    else void flushPendingAutosave();
  }, [flushPendingAutosave, saveUntitled]);

  // Highlights are driven by the query alone, NOT by whether the find bar is
  // visible — so opening a workspace-search result can highlight the match
  // without showing the bar. An empty query clears the highlights. Re-applies
  // after the editor remounts for a new doc (keyed by loadKey) and after a
  // split focus swap retargets editorRef (keyed by activeId; the swap clears
  // the demoted editor's highlights itself); calls before mount are buffered
  // inside Editor.
  useEffect(() => {
    if (findQuery) {
      editorRef.current?.setSearch(findQuery, findCase);
    } else {
      editorRef.current?.clearSearch();
    }
  }, [findQuery, findCase, loadKey, activeId]);

  // Closing the bar ends the find session: clear the query (which clears the
  // highlights via the effect above).
  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery("");
    // A sheet has the keys back: the cell the find stopped at is its
    // selected one, to walk on from or to type in. A note's caret is
    // wherever it was left, so a note has them when it is pressed.
    if (frontSheetRef.current) editorRef.current?.focus();
  }, []);

  // ⌘⇧F: reveal the sidebar in Search mode and focus its input. With no
  // workspace open yet, pick a folder first, then drop into search.
  const openWorkspaceSearch = useCallback(async () => {
    if (workspaceRoot) {
      setSidebarOpen(true);
      setSidebarMode("search");
      setWsFocusToken((t) => t + 1);
      return;
    }
    try {
      const chosen = await backend.localFiles?.pickFolder();
      if (chosen) {
        await openWorkspace(chosen);
        setSidebarMode("search");
        setWsFocusToken((t) => t + 1);
      }
    } catch (e) {
      console.error("open folder failed", e);
    }
  }, [workspaceRoot, openWorkspace]);

  // Open a workspace-search result: load the file, then seed the search query
  // so the match is highlighted and scrolled into view (WYSIWYG has no line to
  // jump to). We deliberately do NOT open the find bar — the highlight alone is
  // the "you landed here" cue; Esc clears it (see the keydown handler). A
  // document found by its name alone (null) just opens, as from the tree.
  const openResult = useCallback(
    async (p: string, query: string | null) => {
      if (query === null) {
        await openTab(p);
        return;
      }
      viewPrefsRef.current.set(p, "md"); // the match lives in the markdown
      await openTab(p);
      if (docViewRef.current === "html") await selectDocView("md");
      setFindCase(wsCase);
      setFindQuery(query);
    },
    [openTab, selectDocView, wsCase],
  );

  // The shortcuts that work wherever focus is (APP_SHORTCUTS): the window key
  // handlers below and an html view's frame, which keys stop at and which
  // passes these out by name (see HtmlView), both land here.
  const runShortcut = useCallback(
    (shortcut: AppShortcut) => {
      switch (shortcut) {
        case "back":
          return goStep(-1);
        case "forward":
          return goStep(1);
        case "zoom-in":
          return setDocZoom((z) => stepDocZoom(z, 1));
        case "zoom-out":
          return setDocZoom((z) => stepDocZoom(z, -1));
        case "zoom-reset":
          return setDocZoom(DOC_ZOOM_DEFAULT);
        case "close-tab":
          // Asking first if it is an untitled note with text; with none left
          // it closes the window (see onCloseRequested). A sheet in front
          // is the tab that closes: its note stays.
          if (frontSheetRef.current) closeSheet(frontSheetRef.current);
          else if (activeIdRef.current) void closeTab(activeIdRef.current);
          else backend.windows?.close();
          return;
        case "new-tab":
          return void newUntitled();
        case "search":
          return void openWorkspaceSearch();
        case "open-file":
          return void openFilePicker();
        case "open-folder":
          return void openFolderPicker();
        case "open-file-window":
          return void openFileInNewWindow();
        case "open-folder-window":
          return void openFolderInNewWindow();
        case "next-tab":
          return cycleTab(1);
        case "previous-tab":
          return cycleTab(-1);
        case "next-window":
          return backend.windows?.focusNext(false);
        case "previous-window":
          return backend.windows?.focusNext(true);
        case "split":
          return void toggleSplit();
        case "sidebar":
          if (workspaceRoot) setSidebarOpen((v) => !v);
          return;
        case "history":
          return toggleHistory();
      }
    },
    [
      goStep,
      closeTab,
      closeSheet,
      newUntitled,
      openWorkspaceSearch,
      openFilePicker,
      openFolderPicker,
      openFileInNewWindow,
      openFolderInNewWindow,
      cycleTab,
      toggleSplit,
      workspaceRoot,
      toggleHistory,
    ],
  );

  // ⌘[ and ⌘]: Back and Forward, wherever focus is. Taken in the capture
  // phase, before the editor's own bindings for the two (Milkdown's list
  // indent and table cells, CodeMirror's indent in a code block) can act:
  // Tab and ⇧Tab still do those.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (updateRequiredRef.current) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.code !== "BracketLeft" && e.code !== "BracketRight") return;
      e.preventDefault();
      e.stopPropagation();
      runShortcut(e.code === "BracketLeft" ? "back" : "forward");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [runShortcut]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (updateRequiredRef.current) return;
      // Esc dismisses an active in-file highlight even when the find bar isn't
      // shown (e.g. after landing on a workspace-search result). When the bar IS
      // open and its input is focused, FindBar handles Esc itself; this is the
      // fallback for when focus is elsewhere.
      if (e.key === "Escape") {
        if (findQueryRef.current) {
          setFindOpen(false);
          setFindQuery("");
        }
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      // ⌘⌥M: comment on the selected words. In a note it is the selection
      // toolbar's Comment; an html page hears the key itself (HtmlView), and
      // its frame takes it before the shortcuts below, as this does.
      if (e.altKey && e.code === "KeyM") {
        if (docViewRef.current === "md" && editorRef.current?.commentSelection()) e.preventDefault();
        return;
      }
      // ⇧⌘C: copy the selected words as Markdown (clipboard.ts). A note's
      // alone, and wherever focus is in it, a code block included; a text
      // field keeps the key, and so does an html page.
      if (e.shiftKey && !e.altKey && e.code === "KeyC") {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
        if (docViewRef.current === "md" && editorRef.current) {
          e.preventDefault();
          editorRef.current.copyAsMarkdown();
        }
        return;
      }
      // An html view's frame matches these as this does, branch for branch
      // and in this order (appShortcut, htmlBridge.ts) — change both.
      const k = e.key.toLowerCase();
      if (k === "f" && e.shiftKey) {
        e.preventDefault();
        runShortcut("search");
      } else if (k === "f" && !e.shiftKey) {
        e.preventDefault();
        const active = tabsRef.current.find((t) => t.id === activeIdRef.current);
        // Find drives the markdown editor; there's nothing to search in the
        // rendered html view.
        if (active && !active.missing && !holdsNoDocument(active) && docViewRef.current === "md") {
          setFindOpen(true);
          setFindFocusToken((t) => t + 1);
        }
      } else if (k === "s" && !e.shiftKey) {
        e.preventDefault();
        handleSave();
      } else if ((k === "n" || k === "t") && !e.shiftKey) {
        // ⌘N and ⌘T both open a new untitled tab (⌘T is the macOS/VS Code
        // "new tab" convention; the tab-per-document model makes them the same).
        e.preventDefault();
        runShortcut("new-tab");
      } else if (k === "w" && !e.shiftKey) {
        // ⌘W closes the active tab; ⌘⇧W always closes the window (native
        // menu item). VS Code / Chrome convention.
        e.preventDefault();
        runShortcut("close-tab");
      } else if (k === "backspace") {
        // ⌘⌫ moves the selected entries to the Trash — but only when focus is
        // outside the editor, so it stays Milkdown's delete-to-line-start while
        // typing. (A sidebar-row handler can't be relied on: WebKit doesn't
        // focus buttons on click, so the row never holds focus to receive the
        // key.)
        const t = e.target as HTMLElement | null;
        if (t?.isContentEditable || t?.closest(".editor-wrap")) return;
        // In a text field it is the field's own: delete to the line's start,
        // or the word before the caret.
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
        const sels = sidebarSelectionRef.current;
        if (
          workspaceRoot != null &&
          sidebarOpen &&
          (sels.length > 1 || sels[0]?.kind === "dir")
        ) {
          // A multi-selection (or a folder — never an open tab) can only be
          // targeted while its highlight is visible in the tree. A single
          // selected FILE falls through to the active tab below: tree rows
          // never hold focus (see above), so the tab is the safer read of
          // what "the selected file" means.
          e.preventDefault();
          void deleteEntries(sels);
        } else {
          const active = tabsRef.current.find((tb) => tb.id === activeIdRef.current);
          if (active?.kind === "file") {
            e.preventDefault();
            void deleteEntries([{ path: active.path, kind: "file" }]);
          }
        }
      } else if ((k === "c" || k === "x" || k === "v") && !e.shiftKey && !e.altKey) {
        // ⌘C/⌘X/⌘V on sidebar entries (VS Code's explorer clipboard) — only
        // when focus is outside the editor and any text field, and no text is
        // selected anywhere, so the native text clipboard keeps working
        // everywhere it does today.
        const t = e.target as HTMLElement | null;
        if (t?.isContentEditable || t?.closest(".editor-wrap")) return;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
        if (!(window.getSelection()?.isCollapsed ?? true)) return;
        if (workspaceRoot == null || !sidebarOpen) return;
        if (k === "v") {
          const sels = sidebarSelectionRef.current;
          const primary = sels[sels.length - 1];
          const selDir = primary ? (primary.kind === "dir" ? primary.path : dirname(primary.path)) : null;
          // Nothing is pasted into a connected workspace's top, in no section.
          const destDir = selDir && selDir !== workspaceRoot ? selDir : libraryDir;
          e.preventDefault();
          if (destDir) void pasteEntries(destDir);
        } else {
          const sels = sidebarSelectionRef.current;
          if (sels.length === 0) return;
          e.preventDefault();
          void copyEntries(sels, k === "x");
        }
      } else if (e.code === "KeyO") {
        // Use e.code, not e.key: on macOS holding ⌥ remaps e.key (⌥O → "ø").
        // ⌥ → open in a NEW window; ⇧ → folder instead of file.
        e.preventDefault();
        if (e.altKey) runShortcut(e.shiftKey ? "open-folder-window" : "open-file-window");
        else runShortcut(e.shiftKey ? "open-folder" : "open-file");
      } else if (e.code === "Tab" && e.ctrlKey) {
        // Ctrl+Tab / Ctrl+⇧Tab: cycle tabs within this window (VS Code style).
        e.preventDefault();
        runShortcut(e.shiftKey ? "previous-tab" : "next-tab");
      } else if (e.code === "Backquote" && e.metaKey) {
        // ⌘` / ⌘⇧`: cycle between this app's windows (Safari style).
        e.preventDefault();
        runShortcut(e.shiftKey ? "previous-window" : "next-window");
      } else if (e.code === "Backslash" && e.shiftKey) {
        // ⌘⇧\ (reads as "|" in e.key, hence e.code): toggle the split view.
        e.preventDefault();
        runShortcut("split");
      } else if (k === "\\") {
        e.preventDefault();
        runShortcut("sidebar");
      } else if (e.code === "KeyH" && e.altKey && e.shiftKey) {
        // ⌥⇧⌘H: the version rail for the open document (⌥⌘H hides every
        // other app on a Mac). e.code, not e.key: on macOS ⌥ remaps e.key.
        e.preventDefault();
        runShortcut("history");
      } else if (e.code === "Equal" || e.code === "NumpadAdd") {
        // ⌘+ / ⌘- / ⌘0: document zoom, both versions (see DOC_ZOOM_STEPS).
        // e.code, not e.key: on most layouts ⌘+ arrives as ⌘⇧= — matching the
        // physical key accepts it with or without shift, like every browser.
        // It fires wherever focus is (typing included): resizing the text you
        // are reading is never ambiguous.
        e.preventDefault();
        runShortcut("zoom-in");
      } else if (e.code === "Minus" || e.code === "NumpadSubtract") {
        e.preventDefault();
        runShortcut("zoom-out");
      } else if (e.code === "Digit0" || e.code === "Numpad0") {
        e.preventDefault();
        runShortcut("zoom-reset");
      } else if (k === "z" && !e.shiftKey) {
        // ⌘Z restores a trashed file — but only when focus is outside the
        // editor, so it stays as Milkdown's text-undo while typing.
        const t = e.target as HTMLElement | null;
        if (t?.isContentEditable || t?.closest(".editor-wrap")) return;
        if (deletedStackRef.current.length) {
          e.preventDefault();
          void undoDelete();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleSave,
    runShortcut,
    deleteEntries,
    copyEntries,
    pasteEntries,
    workspaceRoot,
    libraryDir,
    sidebarOpen,
    undoDelete,
  ]);

  useEffect(() => {
    const active = tabs.find((t) => t.id === activeId);
    // A file goes by its full name here; an untitled note by its title.
    const name = !active
      ? "Doklin"
      : active.kind === "untitled"
        ? tabLabel(active)
        : basename(active.path);
    const edited = active != null && (dirty || isUnsaved(active));
    backend.setTitle(`${edited ? "● " : ""}${name}`);
  }, [tabs, activeId, dirty]);

  // Stable element/handle sinks for the two panes (inline arrows would
  // re-fire ref callbacks every render).
  const setLeftWrapEl = useCallback((el: HTMLElement | null) => {
    wrapElsRef.current.left = el;
  }, []);
  const setRightWrapEl = useCallback((el: HTMLElement | null) => {
    wrapElsRef.current.right = el;
  }, []);
  const setLeftHtmlHandle = useCallback((h: HtmlViewHandle | null) => {
    htmlHandlesRef.current.left = h;
  }, []);
  const setRightHtmlHandle = useCallback((h: HtmlViewHandle | null) => {
    htmlHandlesRef.current.right = h;
  }, []);
  const hoverLeft = useCallback(() => {
    hoverSideRef.current = "left";
  }, []);
  const hoverRight = useCallback(() => {
    hoverSideRef.current = "right";
  }, []);
  const hoverNone = useCallback(() => {
    hoverSideRef.current = null;
  }, []);
  const scrollLeftWrap = useCallback(() => handleWrapScroll("left"), [handleWrapScroll]);
  const scrollRightWrap = useCallback(() => handleWrapScroll("right"), [handleWrapScroll]);
  const htmlRatioLeft = useCallback(
    (r: number) => publishPaneScroll("left", r),
    [publishPaneScroll],
  );
  const htmlRatioRight = useCallback(
    (r: number) => publishPaneScroll("right", r),
    [publishPaneScroll],
  );
  const promoteLeft = useCallback(() => promotePane("left"), [promotePane]);
  const promoteRight = useCallback(() => promotePane("right"), [promotePane]);
  // Pane-level pointerdown (capture): promote the unfocused pane — except
  // for header interactions, whose controls target the pane BY SIDE and must
  // act on the un-promoted wiring (promoting first would retarget their
  // click to the wrong document).
  const panePointerDownLeft = useCallback(
    (e: React.PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(".pane-header")) return;
      promotePane("left");
    },
    [promotePane],
  );
  const panePointerDownRight = useCallback(
    (e: React.PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(".pane-header")) return;
      promotePane("right");
    },
    [promotePane],
  );

  const resizeSidebar = useCallback((w: number) => {
    setSidebarWidth(Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, Math.round(w))));
  }, []);

  // Divider drag: live ratio while the pointer moves, clamped so neither
  // pane collapses.
  const onDividerPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const area = editorAreaRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      setSplitRatio(Math.min(0.8, Math.max(0.2, (ev.clientX - rect.left) / rect.width)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);

  const activeTab = tabs.find((t) => t.id === activeId) ?? null;
  const activeMissing = activeTab?.missing === true;
  // A file that is not a document: its tab says so, with no document loaded.
  const activeUnsupported = activeTab != null && isUnsupportedTab(activeTab);
  // Nothing to edit, find in, publish or split: a ghost, or not a document.
  const activeNoDoc = activeMissing || activeUnsupported || activeTab?.kind === "board";
  const showSidebar = workspaceRoot != null && sidebarOpen;

  // Which ways in this platform has. One left undefined is a button or a
  // menu row that is not shown; the surfaces behind it are rendered only
  // with the group they call.
  const versionStore = backend.versions;
  const { setup, sync, access } = backend;
  // Sharing is offered where it can be done and where there is a list of
  // people to share with.
  const sharing = access && backend.shares ? { access, shares: backend.shares } : undefined;
  const onJoinWorkspace = setup ? () => setCloudSetup("redeem") : undefined;
  const onNewNote = backend.untitled ? () => void newUntitled() : undefined;
  const onPickFile = backend.localFiles ? openFilePicker : undefined;
  const onPickFolder = backend.localFiles ? openFolderPicker : undefined;
  const ownWindows = backend.localFiles != null && backend.windows != null;
  const history = backend.history;
  const onHistory = history ? (path: string) => void openHistory(path) : undefined;
  // A file tab's menu after its Close items: what the file's row in the
  // sidebar offers that fits a tab, offered as the sidebar offers it — a
  // link and a path for a document in a section of the connected
  // workspace, Finder for anything on this Mac, history for a document.
  // A tab whose file is missing has nowhere to point at.
  const tabFileItems = (tab: DocTab): ContextMenuItem[][] => {
    const doc = !isUnsupportedTab(tab);
    const rel = workspaceRoot ? relPathIn(workspaceRoot, tab.path) : null;
    const forAgent =
      doc && !tab.missing && cloudForRoot && rel !== null ? agentPath(cloudForRoot, rel, false) : null;
    // A prompt for a view, for a note shown in a pane, whose view is known:
    // to make one, or to change the one it has. A document that still has
    // an html version from before views is handed its move to one instead
    // (the html that is left: docs/custom-views-plan.md).
    const shownHere = tab.id === activeId || tab.id === split?.tabId;
    const viewText = viewTexts.get(tab.path);
    const withHtml =
      isHtmlPath(tab.path) || (shownHere && (tab.id === split?.tabId && split.doc ? split.doc.hasHtml : hasHtml));
    const prompt: ContextMenuItem | null = !forAgent
      ? null
      : shownHere && viewText !== undefined
        ? { label: viewWords.COPY_CHANGE_PROMPT, onClick: () => copyViewPrompt(viewWords.viewPrompt("change", tabLabel(tab), forAgent)) }
        : withHtml
          ? { label: viewWords.COPY_MOVE_PROMPT, onClick: () => copyViewPrompt(viewWords.viewPrompt("move", tabLabel(tab), forAgent)) }
          : shownHere
            ? { label: viewWords.COPY_MAKE_PROMPT, onClick: () => copyViewPrompt(viewWords.viewPrompt("make", tabLabel(tab), forAgent)) }
            : null;
    const copy: ContextMenuItem[] = forAgent
      ? [
          { label: "Copy link", onClick: () => void copyPageLink(tab.path) },
          { label: "Copy path", onClick: () => copyAgentPath(forAgent) },
          ...(prompt ? [prompt] : []),
        ]
      : [];
    const more: ContextMenuItem[] = [];
    if (backend.localFiles && !tab.missing) {
      more.push({ label: "Reveal in Finder", onClick: () => void revealInFinder(tab.path) });
    }
    if (doc && history?.keeps(tab.path) && onHistory) more.push({ label: "Version history…", onClick: () => onHistory(tab.path) });
    if (doc && !tab.missing && onInfo) more.push({ label: "Info…", onClick: () => onInfo(tab.path) });
    return [copy, more];
  };
  const activeFilePath = activeTab?.kind === "file" ? activeTab.path : null;
  const activeBoardPath = activeTab?.kind === "board" ? activeTab.path : null;
  // The tree shows where the open document or board is: each time another
  // becomes the active tab (from search, a link, another tab, an open from
  // outside) the folders above it open and its row scrolls into view.
  useEffect(() => {
    setRevealRequest(
      activeFilePath
        ? { path: activeFilePath, kind: "file" }
        : activeBoardPath
          ? { path: activeBoardPath, kind: "board" }
          : null,
    );
  }, [activeFilePath, activeBoardPath]);
  // The document this window is editing — never a file that isn't one.
  const activeDocPath = activeUnsupported ? null : activeFilePath;
  // Presence: tell the engines which document this window is editing (a
  // file, or nothing) so other devices see "editing Projects/plan.md". The
  // Rust side decides which connected workspace, if any, it concerns.
  useEffect(() => {
    void backend.cloud.setActivity(activeDocPath).catch(() => {});
  }, [activeDocPath]);
  // Leases: the same report is this Mac's claim on the
  // document, and the status says which documents another Mac holds. One of
  // those opens view-only under a banner with *Take over*; it is advisory, so
  // nothing here refuses a write — the editor simply stops taking input, and
  // goes live again the moment the status says the lease moved.
  const activeLease = useMemo(() => leaseFor(cloudStatuses, activeDocPath), [cloudStatuses, activeDocPath]);
  const activeLeaseRef = useRef(activeLease);
  activeLeaseRef.current = activeLease;
  const leased = activeLease != null;
  const takeOverActive = useCallback(() => {
    const held = activeLeaseRef.current;
    if (held && activeDocPath) void backend.cloud.takeOver(held.status.root, activeDocPath).catch(() => {});
  }, [activeDocPath]);
  // An owner took this Mac's access to a workspace away. The engine has
  // already deleted the copy here — the folder, and
  // what Doklin kept for it — so this window lets go of it: its tabs close,
  // the folder stops being this window's, and a notice says what happened.
  // Every window hears the event; one that has nothing of that workspace
  // open stays quiet, except the main window, so the notice is always seen.
  const [removedNotice, setRemovedNotice] = useState<CloudRemovedEvent | null>(null);
  const readyRef = useRef(false);
  readyRef.current = ready;
  // Close the tabs of files that are gone from this Mac. There is nothing to
  // save, so the open document's writers stand down before its tab closes:
  // closing flushes, and a flush into a folder that no longer exists is an
  // error about a file nobody has any more.
  const closeGoneTabs = useCallback(
    async (under: (path: string) => boolean) => {
      if (pathRef.current && under(pathRef.current)) {
        catchUpWithEditor();
        if (autosaveTimerRef.current != null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        if (sidecarWriteTimerRef.current != null) {
          window.clearTimeout(sidecarWriteTimerRef.current);
          sidecarWriteTimerRef.current = null;
        }
        lastSavedRef.current = currentMarkdownRef.current;
      }
      if (historyForRef.current && under(historyForRef.current)) {
        setHistoryFor(null);
        setVersionPreview(null);
      }
      const doomed = tabsRef.current.filter((t) => t.kind !== "untitled" && under(t.path));
      for (const t of doomed) await closeTab(t.id);
    },
    [catchUpWithEditor, closeTab],
  );
  const leaveRemovedWorkspace = useCallback(
    async (e: CloudRemovedEvent) => {
      const key = `${e.root}@${e.at}`;
      if (shownRemovals.has(key)) return;
      shownRemovals.add(key);
      const under = (p: string) => p === e.root || p.startsWith(`${e.root}/`);
      const here = sessionWorkspaceRoot === e.root;
      const open = tabsRef.current.some((t) => t.kind !== "untitled" && under(t.path));
      if (!here && !open && !isMainWindow) return;
      setHistoryFor(null);
      setVersionPreview(null);
      await closeGoneTabs(under);
      if (here) {
        setCloudPage(null);
        setShareTarget(null);
        setLibraryDialog(null);
        setHistoryRoot(null);
        setDeletedFor(null);
        forgetStoredSession(e.root);
        forgetTreeView(e.root);
        sessionWorkspaceRoot = null;
        setWorkspaceRoot(null);
        selectSidebarEntries([]);
        // What is left — untitled notes, files from elsewhere — is the
        // window's own now, with no folder behind it.
        writeStoredSession(tabsRef.current, activeIdRef.current);
      }
      setRemovedNotice(e);
    },
    [closeGoneTabs, selectSidebarEntries],
  );
  // Something shared left this device, or a private library did: it is no
  // longer this person's to open, or it was deleted — the engine has already
  // removed its copy.
  // The tabs of what was in it close; and unless giving it up was done
  // here, a line says why it is gone. `e.path` is a folder, or a document
  // without its extension.
  const leaveSpaceFolder = useCallback(
    async (e: CloudSpaceLeftEvent) => {
      const at = `${e.root}/${e.path}`;
      const under = (p: string) => p === at || p.startsWith(`${at}/`) || documentStem(p) === at;
      await closeGoneTabs(under);
      const mine = givenUpRef.current.delete(at);
      if (e.root !== sessionWorkspaceRoot) return;
      setHistoryRoot((r) => (r && under(r) ? null : r));
      setDeletedFor((d) => (d && under(d) ? null : d));
      setTreeRefreshToken((t) => t + 1);
      if (!mine) {
        pushToast("info", spaceLeftText(e, backend.device));
      }
    },
    [closeGoneTabs, pushToast],
  );
  // Something shared is somewhere else on this device now: sync moved it
  // where it sits, or renamed it as somebody renamed it. What is open from
  // where it was is where it is, and so is how its folders were left open.
  const followSpaceMoved = useCallback(
    async (e: CloudSpaceMovedEvent) => {
      for (const move of e.moves) {
        await repointMoved(`${e.root}/${move.from}`, `${e.root}/${move.to}`, move.dir ? "dir" : "file");
        if (move.dir) moveTreeViewPath(e.root, move.from, move.to);
      }
      if (e.root !== sessionWorkspaceRoot) return;
      setTreeViewEpoch((n) => n + 1);
      setTreeRefreshToken((t) => t + 1);
    },
    [repointMoved],
  );
  // Sync wrote files: the tree refreshes (open tabs already reload through
  // the file watcher). A merge that left a conflict copy, or a mass
  // deletion the engine is holding, becomes a notice carrying the one
  // action that matters.
  // A removal can land before this window is listening, or before its tabs
  // are back: an engine hears it on first contact, at launch. So the event is
  // only acted on once the session is restored, and the list of everything
  // removed since the app started is read at that moment — whichever tells
  // this window first, it acts once.
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void backend.sync
      ?.removed()
      .then(async (removed) => {
        for (const e of removed) if (live) await leaveRemovedWorkspace(e);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ready, leaveRemovedWorkspace]);
  useEffect(() => {
    const sync = backend.sync;
    const uns = [
      backend.cloud.onApplied((e) => {
        if (e.root === sessionWorkspaceRoot) setTreeRefreshToken((t) => t + 1);
      }),
      backend.cloud.onConflict((e) => {
        pushToast("warn", `${e.by} and this ${backend.device} both changed ${e.path} — both versions are kept.`, {
          label: "Open the copy",
          run: () => void openTab(`${e.root}/${e.conflictPath}`),
        });
      }),
      backend.cloud.onSpaceLeft((e) => {
        if (readyRef.current) void leaveSpaceFolder(e);
      }),
      backend.cloud.onSpaceMoved((e) => {
        if (readyRef.current) void followSpaceMoved(e);
      }),
    ];
    // What only a device with a copy of its own hears.
    if (sync) {
      uns.push(
        sync.onRemoved((e) => {
          if (readyRef.current) void leaveRemovedWorkspace(e);
        }),
        sync.onAddressTaken((e) => {
          pushToast(
            "warn",
            `The address "${e.slug}" is already taken on this domain, so ${basename(e.path)} was not published.`,
          );
        }),
        sync.onPendingDeletes((e) => {
          setPendingDeletes(e);
          if (e.count > 0) {
            pushToast(
              "warn",
              `${e.count} files disappeared from ${basename(e.root)} — sync is holding the deletion.`,
              { label: "Review…", run: () => openCloud("sync") },
            );
          }
        }),
        // Many new documents at once: the notice asks, with both answers on it.
        sync.onPendingAdds((e) => {
          setPendingAdds(e);
          if (e.root !== sessionWorkspaceRoot || e.count === 0) return;
          const answer = (yes: boolean) => () => {
            addsToastRef.current = null;
            sync.confirmAdds(e.root, yes).catch((err) => pushToast("error", errText(err)));
          };
          if (addsToastRef.current != null) dismissToast(addsToastRef.current);
          addsToastRef.current = pushToast(
            "warn",
            addsQuestion(e.count, e.folders),
            { label: e.count === 1 ? "Sync it" : "Sync them", run: answer(true) },
            { label: "Not now", run: answer(false) },
          );
        }),
      );
    }
    const versions = backend.versions;
    if (versions) {
      uns.push(
        // A restore wrote a document: the tree refreshes like sync's, and the
        // open editor reloads — the watcher stays quiet for our own writes.
        // The event names the store's folder: the workspace's own, or one of
        // its sections' (Library's, in a connected workspace).
        versions.onApplied((e) => {
          const ws = sessionWorkspaceRoot;
          if (ws && (e.root === ws || e.root.startsWith(`${ws}/`))) setTreeRefreshToken((t) => t + 1);
          if (pathRef.current && e.paths.includes(pathRef.current)) void reloadFromDisk();
        }),
        // Every store's size, horizon and count, on every capture and sweep —
        // what the Versions settings reads.
        versions.onStatus((s) => setVersionStatuses(s)),
      );
    }
    return () => {
      for (const un of uns) un();
    };
  }, [openTab, pushToast, dismissToast, reloadFromDisk, leaveRemovedWorkspace, leaveSpaceFolder, followSpaceMoved, openCloud]);
  // Answered somewhere else — the Cloud window, another window — the question
  // leaves the notice too. A pass runs through "syncing" while it waits.
  const cloudPhase = cloudForRoot?.phase;
  useEffect(() => {
    if (addsToastRef.current == null || cloudPhase === "pending-adds" || cloudPhase === "syncing") return;
    dismissToast(addsToastRef.current);
    addsToastRef.current = null;
  }, [cloudPhase, dismissToast]);
  // The version rail follows the document: switching tabs while it is open
  // shows the new one's history and drops the old one's preview.
  useEffect(() => {
    historyForRef.current = historyFor;
    historyTargetRef.current = activeDocPath;
    const open = historyTargetRef.current;
    if (historyFor && open && open !== historyFor) {
      setHistoryFor(backend.history?.keeps(open) ? open : null);
      setVersionPreview(null);
      setHistoryToken((t) => t + 1);
    }
  }, [activeDocPath, historyFor]);

  // The open note relative to the workspace: what the Live chip publishes
  // and whose presence the facepile shows. Null for an untitled note or a
  // file from outside the workspace.
  const activeRel =
    activeTab?.kind === "file" && workspaceRoot ? relPathIn(workspaceRoot, activeTab.path) : null;
  // Publishing is for a file in a section of the open workspace — not one in
  // no section. A folder not connected offers to connect.
  const chipHere =
    activeRel !== null && (cloudForRoot ? placeOf(cloudForRoot, activeRel).kind !== "nowhere" : !!setup);
  const hereNow = [
    ...new Set((cloudForRoot?.presence ?? []).filter((p) => p.path === activeRel).map((p) => p.name)),
  ];
  // html-only documents render in the iframe alone; there is no markdown
  // version to edit, so the editor never mounts and the MD side is disabled.
  const activeIsHtmlDoc = activeTab?.kind === "file" && isHtmlPath(activeTab.path);
  const showHtmlView = docView === "html" && !activeNoDoc;
  // Split-view render model. `effectiveSplit` guards against a transient
  // record whose tab is mid-close (the janitor effect prunes it right after).
  const splitTab = split ? tabs.find((t) => t.id === split.tabId) ?? null : null;
  const effectiveSplit = split && splitTab ? split : null;
  const focusedSide: PaneSide = effectiveSplit ? otherSide(effectiveSplit.side) : "left";
  const canSplit = activeTab != null && !activeNoDoc;

  /* ---------- What each pane shows: its note, or one of the note's sheets ---------- */

  // The editor a pane holds, as sheets.ts knows it; null for a pane that
  // is not there.
  const paneKey = (side: PaneSide): string | null =>
    side === focusedSide
      ? activeId
      : effectiveSplit && side === effectiveSplit.side
        ? companionScrollKey(effectiveSplit)
        : null;
  // A sheet is the note's markdown: a pane on the note's page, or on an old
  // version of the note, shows no sheet until it is back.
  const paneCovered = (side: PaneSide): boolean =>
    side === focusedSide
      ? docView !== "md" ||
        (versionPreview != null && (versionPreview.docPath === activeTab?.path || versionPreview.detached === true))
      : effectiveSplit?.view !== "md";
  const paneSheet = (side: PaneSide): Sheet | null => {
    const key = paneKey(side);
    return key && !paneCovered(side) ? sheetShownAt(sheets, sheetShown, key) : null;
  };
  const frontSheet = paneSheet(focusedSide);
  frontSheetRef.current = frontSheet?.id ?? null;
  const sheetTabs = useMemo<SheetTab[]>(
    () => sheets.map((sheet) => ({ id: sheet.id, tabId: sheet.tabId, label: sheetLabel(sheet) })),
    [sheets],
  );

  // Sheets whose note's tab is gone go with it, and so does what was kept
  // for an editor that is no more.
  useEffect(() => {
    const open = new Set(tabs.map((t) => t.id));
    const kept = sheetsRef.current.filter((sheet) => open.has(sheet.tabId));
    if (kept.length !== sheetsRef.current.length) {
      const ids = new Set(kept.map((sheet) => sheet.id));
      for (const key of [...sheetScrollsRef.current.keys()]) {
        if (!ids.has(key.slice(key.indexOf("sheet:") + 6))) sheetScrollsRef.current.delete(key);
      }
      adoptSheets(kept);
    }
    const shown = Object.entries(sheetShownRef.current).filter(
      ([key, id]) => open.has(tabOfKey(key)) && kept.some((sheet) => sheet.id === id),
    );
    if (shown.length !== Object.keys(sheetShownRef.current).length) adoptSheetShown(Object.fromEntries(shown));
  }, [tabs, sheets, adoptSheets, adoptSheetShown]);

  // A pane whose editor went from its note to a sheet, from a sheet to its
  // note, or from one sheet to another: the editor has laid the new view
  // out by now (its own layout effect ran first), so the pane is put where
  // that view was left, and the keys go to the editor. Each view of a pane
  // is written as its editor's key and the sheet shown ("" for the note,
  // "covered" under the note's page or an old version).
  const viewOfPane = (side: PaneSide): string => {
    const key = paneKey(side);
    return key ? `${key}\n${paneCovered(side) ? "covered" : (paneSheet(side)?.id ?? "")}` : "";
  };
  const leftView = viewOfPane("left");
  const rightView = viewOfPane("right");
  const paneViewsRef = useRef<Record<PaneSide, string>>({ left: "", right: "" });
  useLayoutEffect(() => {
    const now = { left: leftView, right: rightView };
    for (const side of ["left", "right"] as const) {
      const was = paneViewsRef.current[side];
      paneViewsRef.current[side] = now[side];
      if (!was || !now[side] || was === now[side]) continue;
      const [key, view] = now[side].split("\n");
      const [wasKey, wasView] = was.split("\n");
      // Another editor in the pane puts its own place back when it is
      // ready. A pane that goes under the page or a version, or comes back
      // from one to its note, is handled where that is done.
      if (key !== wasKey || view === "covered" || (view === "" && wasView === "covered")) continue;
      const wrap = wrapElsRef.current[side];
      if (!wrap) continue;
      showPlace(wrap, (view ? sheetScrollsRef.current.get(sheetScrollKey(key, view)) : scrollPositionsRef.current.get(key)) ?? START);
      const editor = editorOfKey(key);
      if (!view && revealKeyRef.current === key) editor?.revealSelection();
      // What the pane shows was changed from the strip, a bar or a key:
      // the next key is the editor's.
      if (key === activeIdRef.current) editor?.focus();
    }
    revealKeyRef.current = null;
  }, [leftView, rightView, editorOfKey]);

  // What each pane's editor knows of its note's links: where the note is in
  // the workspace, and the workspace's documents. One object per note and
  // list, so an editor relinks only when one of them changed.
  const workspaceName = cloudForRoot?.name ?? "this workspace";
  // The workspace's sections as the status last listed them: the same
  // object until one of them changed, where the status itself is a new one
  // with every pass.
  const spacesSaid = JSON.stringify(cloudForRoot?.spaces ?? null);
  const sections = useMemo(() => {
    const spaces = JSON.parse(spacesSaid) as CloudSpace[] | null;
    return spaces && { spaces };
  }, [spacesSaid]);
  useEffect(() => {
    linkPlacesRef.current = { root: workspaceRoot, sections, docs: workspaceDocs };
  }, [workspaceRoot, sections, workspaceDocs]);
  // Whether the note at a workspace-relative path is in a section, where
  // the workspace has them: its first folder is then that section's, which
  // for a private library is called what the library is (`folderWithin`).
  const inSection = useCallback((rel: string) => sections !== null && placeOf(sections, rel).kind !== "nowhere", [sections]);
  // Whom a document's facts name: a person's name or an agent's, "you".
  const nameOfMember = useCallback(
    (id: string | null): string | null => {
      const who = whoIs(id);
      return who && (who.me ? "you" : who.name);
    },
    [whoIs],
  );
  // The shares and the private libraries this person can open, as a
  // sentence about a document in one names it (`Sections.named`,
  // ios/DoklinKit — change both).
  const sharesNamed = useMemo(() => {
    const named = new Map<string, ShareNamed>();
    for (const sp of sections?.spaces ?? []) {
      if (sp.kind === "private") continue;
      named.set(sp.id, {
        name: sp.name,
        alone: [...sp.members, ...sp.above].every((person) => person === meId),
        library: sp.kind === "team",
      });
    }
    return named;
  }, [sections, meId]);
  // Whether this window can share a document: what the warning about
  // somebody who can't open a note offers.
  const canShare = sharing !== undefined && cloudForRoot != null;
  const linkContextOf = useCallback(
    (path: string | null): LinkContext => {
      const rel = path && workspaceRoot ? relPathIn(workspaceRoot, path) : null;
      // Who can open the note is its section's answer; in no section,
      // nobody is there to mention.
      const place = rel ? placeOf(sections, rel) : null;
      const readers = place ? audienceOf({ meId }, place) : null;
      return {
        note: rel ? { path: rel, section: sectionIdOf(sections, rel) } : null,
        docs: workspaceDocs,
        recent: recentDocs,
        workspace: workspaceName,
        shares: sharesNamed,
        placement: "caret",
        people: place && place.kind !== "nowhere" ? workspacePeople : null,
        readers: readers && new Set(readers),
        asked: askForPeople,
        notify: (message, share) => {
          if (share && path && canShare) {
            pushToast("info", message, { label: "Share", run: () => setShareTarget({ path, kind: "file", pick: share.id }) });
          } else pushToast("info", message);
        },
      };
    },
    [workspaceRoot, workspaceDocs, recentDocs, workspaceName, pushToast, sections, sharesNamed, meId, workspacePeople, askForPeople, canShare],
  );
  const activeLinks = useMemo(() => linkContextOf(activeFilePath), [linkContextOf, activeFilePath]);
  const companionPath = split?.doc?.kind === "file" ? split.doc.path : null;
  const companionLinks = useMemo(() => linkContextOf(companionPath), [linkContextOf, companionPath]);

  // Whom the active document's comments can mention, and by which records
  // they are drawn. A pick in a comment's box files its record, which the
  // next write of the sidecar carries when the comment says the name. What
  // a pick tells the author is the iPhone's too (`CommentsModel.notice`,
  // ios/DoklinKit/Sources/DoklinKit/Models/Comments.swift: change both).
  const pickedInComment = useCallback(
    (person: Person) => {
      const id = foldName(person.name);
      const held = metaPeopleRef.current.find((r) => r.id === id);
      if (!held) adoptPersonRecords([...metaPeopleRef.current, { id, member: person.id }]);
      if (held && held.member !== person.id) activeLinks.notify(sameNameNotice(person));
      else if (!canOpen(person, activeLinks.readers)) activeLinks.notify(cannotOpenNotice(person), person);
    },
    [activeLinks, adoptPersonRecords],
  );
  const activeRailPeople = useMemo(
    (): RailPeople | undefined =>
      activeLinks.people
        ? { list: activeLinks.people, readers: activeLinks.readers, records: personRecords, onPick: pickedInComment, asked: askForPeople }
        : undefined,
    [activeLinks, personRecords, pickedInComment, askForPeople],
  );
  // The agents in the active document's comments (src/docAgents.ts). A
  // comment posted here that tags one of the reader's own calls it, through
  // the backend; one said anew calls those it did not tag before.
  const agentTags = useAgentTags(activeFilePath, cloudPage !== null);
  const { ask: askForTags, tag: tagAgent } = agentTags;
  const ownAgents = useMemo(() => taggable(callableAgents, personRecords), [callableAgents, personRecords]);
  const reach = reachOf(cloudForRoot?.phase ?? "offline");
  const activeRailAgents = useMemo(
    (): RailAgents | undefined =>
      activeLinks.people && backend.webhooks
        ? {
            all: workspaceAgents,
            own: ownAgents,
            tags: agentTags.tags,
            reach,
            asked: askForTags,
            onAgain: (thread, comment, agent) => tagAgent(agent, thread, comment),
            onKey: (agent) => openWebhook({ id: agent, name: ownAgents.find((a) => a.id === agent)?.name ?? "" }),
          }
        : undefined,
    [activeLinks, workspaceAgents, ownAgents, agentTags, reach, askForTags, tagAgent, openWebhook],
  );
  const onSaid = useCallback(
    ({ thread, at, body, was }: { thread: string; at: number; body: string; was: string }) => {
      const called = (said: string) => agentsIn(said, metaPeopleRef.current, activeLinks.people ?? NO_PEOPLE, ownAgents);
      const before = called(was);
      for (const agent of called(body)) if (!before.includes(agent)) tagAgent(agent, thread, at);
    },
    [activeLinks, ownAgents, tagAgent],
  );
  useEffect(() => {
    onSaidRef.current = onSaid;
  }, [onSaid]);
  // The other pane's comments are read: who is an agent, and nothing to tag.
  const companionRailAgents = useMemo(
    (): RailAgents | undefined =>
      companionLinks.people
        ? { all: workspaceAgents, own: NO_PEOPLE, tags: [], reach: "now", asked: () => {}, onAgain: () => {}, onKey: () => {} }
        : undefined,
    [companionLinks, workspaceAgents],
  );
  // The documents the active document's comments can link, and the records
  // their links go by. A pick in a comment's box files its record at once,
  // as a person's is: the link is to that file whatever is at its path
  // later. What a pick tells the author is the note's own (`pickNotice`).
  const pickedDocInComment = useCallback(
    (doc: WorkspaceDocument) => {
      const note = activeLinks.note;
      if (!note) return;
      const record = wordsRecord(note.path, doc);
      if (record && !metaLinksRef.current.some((r) => r.id === record.id && r.file === record.file)) {
        adoptLinkRecords(unionRecords(metaLinksRef.current, [record]));
      }
      const notice = pickNotice(doc, note.section, activeLinks.shares?.get(doc.section ?? "") ?? null);
      if (notice) activeLinks.notify(notice);
    },
    [activeLinks, adoptLinkRecords],
  );
  const activeRailLinks = useMemo(
    (): RailLinks | undefined =>
      activeLinks.note
        ? {
            from: activeLinks.note.path,
            section: activeLinks.note.section,
            records: linkRecords,
            docs: activeLinks.docs,
            recent: activeLinks.recent,
            workspace: activeLinks.workspace,
            shares: activeLinks.shares,
            onPick: pickedDocInComment,
          }
        : undefined,
    [activeLinks, linkRecords, pickedDocInComment],
  );
  // The other pane's comments are read, not written.
  const companionLinksSaid = split?.doc?.kind === "file" ? split.doc.metaLinks : null;
  const companionRailLinks = useMemo(
    (): RailLinks | undefined =>
      companionLinks.note && companionLinksSaid
        ? {
            from: companionLinks.note.path,
            section: companionLinks.note.section,
            records: companionLinksSaid,
            docs: companionLinks.docs,
            recent: companionLinks.recent,
            workspace: companionLinks.workspace,
            shares: companionLinks.shares,
          }
        : undefined,
    [companionLinks, companionLinksSaid],
  );
  const companionPeopleSaid = split?.doc?.kind === "file" ? split.doc.metaPeople : null;
  const companionRailPeople = useMemo(
    (): RailPeople | undefined =>
      companionLinks.people && companionPeopleSaid
        ? { list: companionLinks.people, readers: companionLinks.readers, records: companionPeopleSaid }
        : undefined,
    [companionLinks, companionPeopleSaid],
  );

  /* ---------- Tags (src/tags.ts) ----------
     The workspace's tags are its status's (`CloudStatus.tags`): a folder
     that isn't connected has none. A change of the list is the backend's,
     and the status is read again before anything goes on, so what shows
     next is the list with it. A tag change on a note is a write of that
     note, through the save path when it is open. */
  const tagsSaid = JSON.stringify(cloudForRoot?.tags ?? []);
  const tagList = useMemo((): TagDef[] => JSON.parse(tagsSaid), [tagsSaid]);
  // The automatic tags of the documents shown, for their tags rows and the
  // line that says who edited the open one last: read again as the
  // workspace changes, and once a save lands.
  const showsAuto = useMemo(() => tagList.some(isAutoTag), [tagList]);
  const [docFacts, setDocFacts] = useState<ReadonlyMap<string, DocFacts | null>>(new Map());
  const besidePath = split?.doc?.kind === "file" ? split.doc.path : null;
  useEffect(() => {
    if (!workspaceRoot || !syncsHere || dirty) return;
    let live = true;
    for (const path of new Set([activeFilePath, besidePath])) {
      if (path === null) continue;
      backend.documents.facts(workspaceRoot, path).then(
        (facts) => {
          if (live) setDocFacts((was) => new Map(was).set(path, facts));
        },
        (e) => console.error("reading a document's facts failed", e),
      );
    }
    return () => {
      live = false;
    };
  }, [workspaceRoot, syncsHere, treeRefreshToken, activeFilePath, besidePath, dirty]);
  const rowFacts = (path: string) =>
    showsAuto && docFacts.has(path) ? { facts: docFacts.get(path) ?? null, nameOf: nameOfMember } : undefined;
  // Who edited the open document last, and when. What is being typed is an
  // edit of this moment; a file in no workspace was edited when it was
  // written, by nobody in particular. Undefined until that is read.
  const activeFacts = activeFilePath === null ? undefined : docFacts.get(activeFilePath);
  const lastEdit = ((): { at: number | null; by: Maker | null } | undefined => {
    if (dirty) return { at: Date.now(), by: whoIs(meId) };
    if (syncsHere && activeFacts === undefined) return undefined;
    if (activeFacts) return { at: activeFacts.edited, by: whoIs(activeFacts.editedBy) };
    return { at: snapshotRef.current ? (backend.documents.writtenAt?.(snapshotRef.current) ?? null) : null, by: null };
  })();
  const tagListRef = useRef<TagDef[]>(tagList);
  tagListRef.current = tagList;
  const tagRoot = cloudForRoot?.root ?? null;
  const changeTagList = useCallback(
    async (change: (root: string) => Promise<void>): Promise<string | null> => {
      if (!tagRoot) return "Tags belong to a workspace connected to a domain, and this folder isn't connected.";
      try {
        await change(tagRoot);
      } catch (e) {
        return errText(e);
      }
      setCloudStatuses(await backend.cloud.status());
      return null;
    },
    [tagRoot],
  );

  // Change a note's text where it is. The open note takes the change to its
  // block and saves through the save path, after any write in flight; any
  // other is read and written over the rev that was read, once more on a
  // conflict; with `create`, a note that isn't there yet is made with the
  // change. Resolves to a sentence when it couldn't be written.
  const rewriteNote = useCallback(
    async (path: string, change: (text: string) => string, create = false): Promise<string | null> => {
      const name = basename(path).replace(/\.(md|markdown|mdown|mkd)$/i, "");
      if (pathRef.current === path) await savingRef.current;
      if (pathRef.current === path) {
        const before = frontmatterRef.current + lastDiskMdRef.current;
        const head = splitFrontmatter(change(before)).head;
        if (head === frontmatterRef.current) return null;
        frontmatterRef.current = head;
        setFrontmatter(head);
        catchUpWithEditor();
        if (currentMarkdownRef.current !== lastSavedRef.current) {
          // Typing waits to be saved: it goes with the block, as one write.
          if (autosaveTimerRef.current != null) {
            window.clearTimeout(autosaveTimerRef.current);
            autosaveTimerRef.current = null;
          }
          savingRef.current = writeToDisk(path, currentMarkdownRef.current);
        } else {
          // Nothing typed: the block goes in front of the body as the disk
          // has it, never the editor's rendering of it. A person tag set or
          // cleared takes the sidecar with it, its records with the ones the
          // tags now use, somebody just picked among them.
          const tagged = personTagMentions(head, tagListRef.current);
          const touched = tagged.join("\n") !== personTagMentions(diskHeadRef.current, tagListRef.current).join("\n");
          const next = touched ? composeActiveMeta() : null;
          const meta = next && (!metaIsEmpty(next) || htmlSidecarExistsRef.current) ? serializeEntityMeta(next) : undefined;
          savingRef.current = (async () => {
            try {
              const saved = await backend.documents.save(path, { text: head + lastDiskMdRef.current, meta }, snapshotRef.current);
              if (pathRef.current === path && saved.rev) {
                snapshotRef.current = saved.rev;
                diskHeadRef.current = head;
                if (next) adoptPersonRecords(next.people);
                if (meta !== undefined) htmlSidecarExistsRef.current = true;
              }
            } catch (e) {
              if (pathRef.current !== path) return;
              if (e instanceof SaveConflict) setConflict({ theirs: e.current });
              else console.error("saving the tags failed", e);
            }
          })();
        }
        await savingRef.current;
        if (diskHeadRef.current === head) return null;
        return conflictRef.current
          ? `${name} changed somewhere else, so its tags weren't saved. Reload it or keep yours, then try again.`
          : `Couldn't save the tags on ${name}.`;
      }
      for (let tries = 0; tries < 2; tries += 1) {
        let read: DocumentText | null = null;
        try {
          read = await backend.documents.read(path);
        } catch (e) {
          if (!create) return `Couldn't read ${name}: ${errText(e)}`;
        }
        const text = read?.text ?? "";
        const next = change(text);
        if (read && next === text) return null;
        try {
          const saved = await backend.documents.save(path, { text: next }, read?.rev ?? null);
          // A note in the other pane follows: a write of this window's own
          // is never reported back to it.
          const s = splitRef.current;
          if (s?.doc && s.doc.path === path && saved.rev) {
            setSplitState({ ...s, doc: { ...s.doc, head: splitFrontmatter(next).head, snapshot: saved.rev } });
          }
          return null;
        } catch (e) {
          if (!(e instanceof SaveConflict)) return `Couldn't save ${name}: ${errText(e)}`;
        }
      }
      return `${name} kept changing while its tags were saved. Try again in a moment.`;
    },
    [catchUpWithEditor, writeToDisk, setSplitState, composeActiveMeta, adoptPersonRecords],
  );

  const setActiveTag = useCallback(
    (name: string, value: string | null) => {
      const path = pathRef.current;
      if (!path) return;
      void rewriteNote(path, (text) => writeTag(text, name, value === null ? null : { name, value })).then(
        (failed) => {
          if (failed) pushToast("error", failed);
        },
      );
    },
    [rewriteNote, pushToast],
  );

  // A person picked for one of the active note's person tags: their record
  // filed as a comment's pick files it, with what that tells the author,
  // then the tag set to their name, which the write takes the record with.
  const pickedForTag = useCallback(
    (tag: string, person: Person) => {
      pickedInComment(person);
      setActiveTag(tag, person.name);
    },
    [pickedInComment, setActiveTag],
  );
  const activeTagPeople = useMemo(
    (): RowPeople | undefined =>
      activeLinks.people ? { list: activeLinks.people, readers: activeLinks.readers, records: personRecords, onPick: pickedForTag } : undefined,
    [activeLinks, personRecords, pickedForTag],
  );
  const companionTagPeople = useMemo(
    (): RowPeople | undefined =>
      companionLinks.people && companionPeopleSaid
        ? { list: companionLinks.people, readers: companionLinks.readers, records: companionPeopleSaid }
        : undefined,
    [companionLinks, companionPeopleSaid],
  );
  // A board's card moved to another column (or made by its "+ New", or
  // given the tag's first value as the board was made): the note's tag,
  // written as a tag chip writes it.
  const setBoardTag = useCallback(
    (path: string, tag: string, value: string, create = false) =>
      rewriteNote(path, (text) => writeTag(text, tag, { name: tag, value }), create),
    [rewriteNote],
  );

  // Why a card can't change columns: another device holds its note.
  const boardHeldBy = useCallback(
    (path: string): string | null => {
      const held = leaseFor(cloudStatuses, path);
      if (!held) return null;
      return held.lease.own
        ? `It’s open on your other device, ${held.lease.name}, so it can’t change columns for now.`
        : `${held.lease.name} is editing it, so it can’t change columns for now.`;
    },
    [cloudStatuses],
  );

  // *Show as Board…* on a folder: the dialog, then the file, then its tab.
  // `asked`: a tag made for it a moment ago, and the folder's notes with no
  // value for it, which the dialog asks about at once.
  const [boardDialog, setBoardDialog] = useState<{ dir: string; asked: { def: TagDef; names: string[] } | null } | null>(null);
  // *New tag…* from that dialog: the board is grouped by the tag made.
  const boardAfterTagRef = useRef<string | null>(null);
  // The folder grouped by `def`, its notes of `fill` given the tag's first
  // value before: every card then starts in a column of the tag's.
  const makeBoard = useCallback(
    async (dir: string, def: TagDef, fill: string[]): Promise<string | null> => {
      const found = await backend.boards.read(dir).catch(() => null);
      const read = found ? parseBoards(found.text) : null;
      if (found && read === "newer") return "This folder's board was made by a newer version of Doklin. Update Doklin to change it.";
      const left = fill.length > 0 ? await fillFirst(dir, fill, def, boardHeldBy, setBoardTag) : null;
      const board = read && read !== "newer" ? regroup(read, def.name) : newBoard(def.name);
      try {
        await backend.boards.write(dir, serializeBoards(board), found && read ? found : null);
      } catch (e) {
        return errText(e);
      }
      setBoardDialog(null);
      setTreeRefreshToken((t) => t + 1);
      await openBoard(dir);
      if (left) pushToast("error", left);
      return null;
    },
    [openBoard, boardHeldBy, setBoardTag, pushToast],
  );

  // A card right-clicked: the sidebar's menu for its file, shown in the
  // files list.
  const [cardMenu, setCardMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const openCardMenu = useCallback((path: string, x: number, y: number) => {
    setSidebarOpen(true);
    setSidebarMode("files");
    setCardMenu({ path, x, y });
  }, []);
  // *Rename…* in that menu: the note, opened from its board, with its title
  // (the file's name) selected.
  const retitleCard = useCallback(
    (path: string) => {
      const board = tabsRef.current.find((t) => t.kind === "board" && t.path === dirname(path));
      if (board) void openFromBoard(path, board.id, false, true);
    },
    [openFromBoard],
  );

  // A note's own *New tag…* and *Edit…*, and Settings' *Tags*.
  const [tagDialog, setTagDialog] = useState<
    { kind: "new"; note: string | null; file?: NewFileTag } | { kind: "edit"; def: TagDef } | null
  >(null);
  const [tagsPageOpen, setTagsPageOpen] = useState(false);
  const editTagNamed = useCallback((name: string) => {
    const def = tagListRef.current.find((d) => d.name === name);
    if (def) setTagDialog({ kind: "edit", def });
  }, []);
  // Bumped by the Edit menu's *Add Tag…*: the open note's tag menu opens.
  const [addTagToken, setAddTagToken] = useState(0);
  useEffect(() => backend.windows?.onAddTag(() => setAddTagToken((t) => t + 1)), []);
  useEffect(() => backend.windows?.onVersionHistory(toggleHistory), [toggleHistory]);
  // The Edit menu's *Copy as Markdown*. Run as the menu says it, not after a
  // render: the copy is allowed only while the menu's choice is being heard.
  useEffect(
    () =>
      backend.windows?.onCopyAsMarkdown(() => {
        if (docViewRef.current === "md") editorRef.current?.copyAsMarkdown();
      }),
    [],
  );

  // A new tag, at the end of the list; from a note, the note gets `value`.
  // `person`: whom a person tag made from the open note names, filed as a
  // pick is.
  const createTag = useCallback(
    async (def: TagDef, value: string | null, note: string | null, person?: Person): Promise<string | null> => {
      const failed = await changeTagList((root) => backend.cloud.setTag(root, def.name, def));
      if (failed) return failed;
      if (person && note === pathRef.current) pickedInComment(person);
      if (note && value !== null) {
        const unset = await rewriteNote(note, (text) => writeTag(text, def.name, { name: def.name, value }));
        if (unset) return unset;
      }
      // Made from *Show as Board…*: the folder is grouped by it, once the
      // person has agreed to what its notes get.
      const dir = boardAfterTagRef.current;
      boardAfterTagRef.current = null;
      if (dir) {
        try {
          const names = await unvaluedIn(dir, def);
          if (names.length > 0) setBoardDialog({ dir, asked: { def, names } });
          else {
            const unmade = await makeBoard(dir, def, []);
            if (unmade) pushToast("error", unmade);
          }
        } catch (e) {
          pushToast("error", errText(e));
        }
      }
      return null;
    },
    [changeTagList, rewriteNote, makeBoard, pushToast, pickedInComment],
  );

  // A notice that counts as it goes: its text changes in place.
  const retextToast = useCallback(
    (id: number, text: string) => setToasts((ts) => ts.map((t) => (t.id === id ? { ...t, text } : t))),
    [],
  );

  // Rewrite the tag's line in every note on this device that has it: the
  // value renamed, or the name. Found by the search, again and again until
  // it finds no note it hasn't tried (it lists the first of many).
  const renameInNotes = useCallback(
    async (from: string, def: TagDef, renames: [string, string][]): Promise<{ changed: number; failed: string[] }> => {
      const root = workspaceRoot;
      if (!root) return { changed: 0, failed: [] };
      const renamedTag = def.name !== from;
      const newValueOf = new Map(renames.map(([o, n]) => [o.toLowerCase(), n]));
      const queries: TagFilter[][] = renamedTag
        ? [[{ name: from, value: null }]]
        : renames.map(([o]) => [{ name: from, value: o }]);
      const tried = new Set<string>();
      const failed: string[] = [];
      let changed = 0;
      const toast = pushToast("info", "Changing notes…");
      for (const filters of queries) {
        for (;;) {
          const found = await backend.documents.search(root, "", false, filters).catch(() => null);
          const fresh = (found?.files ?? []).map((f) => f.path).filter((p) => !tried.has(p));
          if (fresh.length === 0) break;
          for (const path of fresh) {
            tried.add(path);
            const unwritten = await rewriteNote(path, (text) => {
              const line = keyedLines(text).find((l) => l.key.toLowerCase() === from.toLowerCase());
              if (!line || line.value === null) return text;
              const renamed = newValueOf.get(line.value.toLowerCase());
              if (!renamedTag && renamed === undefined) return text;
              const listed = def.values.find((v) => v.toLowerCase() === line.value!.toLowerCase());
              return writeTag(text, from, { name: def.name, value: renamed ?? listed ?? line.value });
            });
            if (unwritten) failed.push(unwritten);
            else changed += 1;
            retextToast(toast, `Changing notes: ${changed} so far…`);
          }
        }
      }
      dismissToast(toast);
      return { changed, failed };
    },
    [workspaceRoot, rewriteNote, pushToast, retextToast, dismissToast],
  );

  // *Edit*'s save; `saved` once the list is. A rename puts the new name or
  // value in the list, keeps the old beside it (an old name at the end,
  // where the list has room), rewrites the notes, and only then takes the
  // old out, so one that stops part-way leaves nothing reading as wrong.
  const editTag = useCallback(
    async ({ from, def, renames }: TagEdit, saved: () => void): Promise<string | null> => {
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const renamedTag = def.name !== from;
      if (!renamedTag && renames.length === 0) {
        const failed = await changeTagList((root) => backend.cloud.setTag(root, from, def));
        if (!failed) saved();
        return failed;
      }
      const both = def.values.flatMap((v) => {
        const old = renames.find(([, n]) => n === v)?.[0];
        return old !== undefined && !same(old, v) ? [old, v] : [v];
      });
      const keepOld = renamedTag && !same(from, def.name) && tagListRef.current.length < TAGS_MAX;
      const failed = await changeTagList(async (root) => {
        await backend.cloud.setTag(root, from, { ...def, values: both });
        if (keepOld) await backend.cloud.setTag(root, from, { ...def, name: from, values: both });
      });
      if (failed) return failed;
      saved();
      const done = await renameInNotes(from, def, renames);
      // The Drive's files, after the notes and before the old name leaves
      // the list: the worker changes every file's row at once. Offline it
      // is refused, and the files keep the old name until it is tried again.
      const drive = backend.drive;
      if (drive && workspaceRoot) {
        try {
          for (const [old, now] of renames) await drive.renameTag(workspaceRoot, from, from, [old, now]);
          if (renamedTag) await drive.renameTag(workspaceRoot, from, def.name);
        } catch (e) {
          done.failed.push(`The Drive's files still say ${from}: ${errText(e)}`);
        }
      }
      // Every board grouped by it, after its notes and before the old name
      // leaves the list.
      if (renamedTag && workspaceRoot) {
        for (const dir of await backend.boards.folders(workspaceRoot).catch(() => [] as string[])) {
          const found = await backend.boards.read(dir).catch(() => null);
          const read = found ? parseBoards(found.text) : null;
          if (!found || read === null || read === "newer" || !same(read.tag, from)) continue;
          await backend.boards
            .write(dir, serializeBoards(regroup(read, def.name)), found)
            .catch((e) => done.failed.push(`The board in ${basename(dir)} still says ${from}: ${errText(e)}`));
        }
      }
      const left = await changeTagList(async (root) => {
        if (keepOld) await backend.cloud.removeTag(root, from);
        await backend.cloud.setTag(root, def.name, def);
      });
      if (left) pushToast("error", left);
      if (done.failed.length > 0) {
        const more = done.failed.length - 1;
        pushToast("error", `${done.failed[0]}${more > 0 ? ` ${more} more ${more === 1 ? "note wasn't" : "notes weren't"} changed either.` : ""}`);
      } else {
        pushToast("done", `${done.changed === 1 ? "One note" : `${done.changed} notes`} changed to match.`);
      }
      return null;
    },
    [changeTagList, renameInNotes, pushToast, workspaceRoot],
  );

  const deleteTag = useCallback(
    (name: string): Promise<string | null> => changeTagList((root) => backend.cloud.removeTag(root, name)),
    [changeTagList],
  );

  // No hooks below this line: a hook after the early return crashes React
  // ("rendered more hooks than during the previous render") the moment
  // `ready` flips, unmounting the whole app.
  if (!ready) return null;

  // The switch of a note with a custom view (NoteViewSwitch.tsx): in the
  // tab bar for the note in front, in each pane's header in a split.
  // `markdownOf` is the note as it is now, read again when `stamp` changes.
  const noteViewSwitch = (path: string, name: string, markdownOf: () => string, stamp: unknown, mayRemove: boolean) => {
    const viewText = viewTexts.get(path);
    if (viewText === undefined) return null;
    const rel = workspaceRoot ? relPathIn(workspaceRoot, path) : null;
    return (
      <NoteViewSwitch
        viewText={viewText}
        shown={!shownPlain.has(path)}
        onShow={(shown) => showPlain(path, !shown)}
        markdownOf={markdownOf}
        stamp={stamp}
        title={name}
        agentPath={cloudForRoot && rel !== null ? agentPath(cloudForRoot, rel, false) : null}
        onCopy={copyViewPrompt}
        onRemove={mayRemove ? () => void removeNoteView(path) : undefined}
      />
    );
  };
  // The note in front as it is now: read from where the editor reports it,
  // again once it is saved (`dirty` goes) or read anew.
  const activeMarkdown = () => frontmatterRef.current + currentMarkdownRef.current;
  const activeStamp = dirty ? 1 : initialMarkdown;

  // One editor pane (either side, either role). BOTH roles render the same
  // slot structure — header?, [FindBar?, Editor?, HtmlView?, Missing?,
  // Scratch?, Hud?] — so a focus swap only changes props: the editors are
  // keyed per document and never remount across a swap.
  const renderPane = (side: PaneSide) => {
    if (!effectiveSplit && side === "right") return null;
    const focused = side === focusedSide;
    const s = effectiveSplit;
    const doc = s?.doc ?? null;
    const paneTab = focused ? activeTab : splitTab;
    const paneView: DocView = focused ? docView : s!.view;
    const paneMissing = focused ? activeMissing : doc ? doc.missing : activeMissing;
    // A file that is not a document: no editor, no rendition — the pane says so.
    const paneUnsupported = paneTab != null && isUnsupportedTab(paneTab);
    // A folder shown as a board: the board, and nothing of a document's.
    const paneBoard = paneTab?.kind === "board" ? paneTab : null;

    // A same-document split pane on markdown is a read-only MIRROR of the
    // live editor (see the SplitPane comment).
    const isMirror = !focused && s != null && !s.doc && s.view === "md";
    const showEditorHere =
      !paneUnsupported &&
      !paneBoard &&
      (focused
        ? activeTab != null && !activeMissing && !activeIsHtmlDoc
        : isMirror
          ? !activeMissing
          : doc != null &&
            s!.view === "md" &&
            !doc.missing &&
            !(doc.kind === "file" && isHtmlPath(doc.path)));
    const editorKey = focused
      ? `${activeTab?.id}:${editorSeqRef.current.get(activeTab?.id ?? "") ?? 0}`
      : isMirror
        ? `mirror:${s!.tabId}:${mirror.seq}`
        : `${s!.tabId}:${editorSeqRef.current.get(s!.tabId) ?? 0}`;
    // The focused pane has an editor once its tab's document is installed
    // (loadedIdRef). While another tab's is still being read there is none:
    // one made now would be made from the last note's text and thrown away
    // when the read lands, and making an editor for a long note takes long.
    const editorHere = showEditorHere && (!focused || loadedIdRef.current === activeTab?.id);

    const paneHtmlContent = focused
      ? showHtmlView
        ? htmlContent
        : null
      : doc
        ? s!.view === "html"
          ? doc.htmlContent
          : null
        : htmlContent; // same-document split: the active doc's rendition
    const showHtmlHere =
      paneTab != null && !paneMissing && paneView === "html" && paneHtmlContent != null;

    // *Linked from* is said of a document of the workspace, where it is
    // shown: nothing outside the workspace's folder is linked to by path.
    // It ends a note's text, so it comes with the editor, not ahead of it.
    const linkedFromHere =
      paneTab?.kind === "file" &&
      workspaceRoot != null &&
      paneTab.path.startsWith(`${workspaceRoot}/`) &&
      (editorHere || showHtmlHere);

    // Header facts (split mode only): which toggle sides exist.
    const paneIsHtmlOnlyDoc = focused
      ? activeIsHtmlDoc
      : doc != null ? doc.kind === "file" && isHtmlPath(doc.path) : activeIsHtmlDoc;
    const paneHasHtml = focused ? hasHtml : doc ? doc.hasHtml : hasHtml;

    // An old version shows in the document area itself, read-only, with the
    // live editor hidden behind it — so nothing typed here can ever be
    // autosaved over the newer text.
    const previewHere =
      focused &&
      versionPreview != null &&
      (versionPreview.docPath === paneTab?.path || versionPreview.detached === true);
    // Another Mac holds this document: view-only, under the banner. Only the
    // focused pane can be held against — an unfocused one is read-only
    // already, and promoting it makes it the document this Mac claims.
    const leasedHere = focused && leased && paneTab?.kind === "file";

    // One of the note's tables shown as a sheet, in the note's place.
    const noteKey = paneKey(side);
    const sheetHere = showEditorHere && noteKey ? paneSheet(side) : null;
    const paneReadOnly = !focused || leasedHere;
    // The note's custom view, drawn unless this device shows it plain.
    const panePath = paneTab?.kind === "file" ? paneTab.path : null;
    // The pane's document as `doklin` names it, where an agent can reach it.
    const paneRel = panePath !== null && workspaceRoot ? relPathIn(workspaceRoot, panePath) : null;
    const paneAgentPath = cloudForRoot && paneRel !== null ? agentPath(cloudForRoot, paneRel, false) : null;
    const paneViewText = panePath !== null ? viewTexts.get(panePath) : undefined;
    const paneDrawn =
      panePath !== null && paneViewText !== undefined ? { text: paneViewText, shown: !shownPlain.has(panePath) } : null;
    const paneViewSwitch =
      panePath !== null && paneTab && showEditorHere && !sheetHere
        ? focused || isMirror
          ? noteViewSwitch(panePath, tabLabel(paneTab), activeMarkdown, activeStamp, focused && !leasedHere)
          : doc
            ? noteViewSwitch(panePath, tabLabel(paneTab), () => doc.head + doc.contents, doc.contents, false)
            : null
        : null;

    const wrapClass = `${
      focused
        ? `editor-wrap ${showHtmlView ? "is-html-view" : ""} ${previewHere ? "is-version-preview" : ""}`
        : `editor-wrap ${paneView === "html" ? "is-html-view" : ""}`
    } ${sheetHere ? "is-sheet" : ""}`;

    // What stands over the document: the question a change on disk asks,
    // and who else holds the note. They stand above the pane's scroller,
    // never stuck inside it: the top of the scroller is where a table
    // keeps its header row in view (tablePane.ts), and a sheet its own.
    const banners = (
      <>
        {focused && conflict && (
          // The open document changed on disk under unsaved edits: the
          // question sits over the document it is about.
          <ConflictBanner onReload={() => void reloadFromDisk()} onKeep={keepMyVersion} />
        )}
        {leasedHere && activeLease && showEditorHere && paneView === "md" && !previewHere && (
          <LeaseBanner lease={activeLease.lease} onTakeOver={takeOverActive} />
        )}
        {showHtmlHere && paneAgentPath && mayOn(cloudForRoot, "work") && (
          // A page from before custom views, where the person can have it
          // moved: what became of such pages, and a prompt for their agent
          // (the html that is left: docs/custom-views-plan.md).
          <div className="version-banner html-leaving" data-testid="html-leaving" role="note">
            <div className="version-banner-row">
              <span className="version-banner-text">{viewWords.HTML_LEAVING}</span>
              <span className="version-banner-actions">
                <button
                  className="version-banner-btn"
                  data-testid="html-leaving-copy"
                  title={viewWords.COPY_MOVE_PROMPT}
                  onClick={() => copyViewPrompt(viewWords.viewPrompt("move", tabLabel(paneTab!), paneAgentPath))}
                >
                  {viewWords.COPY_MOVE_SHORT}
                </button>
              </span>
            </div>
          </div>
        )}
      </>
    );

    return (
      <section
        className={`editor-pane ${focused ? "is-focused" : ""} ${
          effectiveSplit ? "is-split" : ""
        }`}
        style={
          effectiveSplit
            ? side === "left"
              ? { flexBasis: `${splitRatio * 100}%` }
              : undefined
            : undefined
        }
        data-side={side}
        onMouseEnter={side === "left" ? hoverLeft : hoverRight}
        onPointerDownCapture={
          side === effectiveSplit?.side && !focused
            ? side === "left"
              ? panePointerDownLeft
              : panePointerDownRight
            : undefined
        }
      >
        {effectiveSplit && paneTab && (
          <PaneHeader
            title={tabLabel(paneTab)}
            focused={focused}
            missing={paneMissing}
            view={paneView}
            hasMd={!paneIsHtmlOnlyDoc}
            hasHtml={paneHasHtml}
            toolSlotRef={side === "left" ? setLeftToolSlot : setRightToolSlot}
            viewSwitch={paneViewSwitch}
            onSelectView={(v) =>
              focused ? void selectDocView(v) : void setCompanionView(v)
            }
            onClose={() => void closePane(side)}
          />
        )}
        <div className="pane-banners">
          {banners}
          <div ref={side === "left" ? setLeftBannerSlot : setRightBannerSlot} />
        </div>
        {sheetHere?.found && paneTab && noteKey && (
          <SheetBar
            sheet={sheetHere}
            noteKey={noteKey}
            note={tabLabel(paneTab)}
            readOnly={paneReadOnly}
            // A note's second view has no comment layer (below).
            comments={!isMirror}
            wrap={sheetWrap}
            onWrap={toggleSheetWrap}
            onFit={() => editorOfKey(noteKey)?.fitSheetColumns()}
            onTool={(name) => editorOfKey(noteKey)?.sheetTool(name)}
            onNote={() => leaveSheet(noteKey, true)}
          />
        )}
        <div
          className={wrapClass}
          ref={side === "left" ? setLeftWrapEl : setRightWrapEl}
          onScroll={side === "left" ? scrollLeftWrap : scrollRightWrap}
        >
          {focused && findOpen && activeTab && !activeNoDoc && docView === "md" && (
            <FindBar
              query={findQuery}
              onQueryChange={setFindQuery}
              count={findInfo.count}
              current={findInfo.current}
              caseSensitive={findCase}
              onToggleCase={() => setFindCase((v) => !v)}
              onNext={() => editorRef.current?.searchNext()}
              onPrev={() => editorRef.current?.searchPrev()}
              onClose={closeFind}
              focusToken={findFocusToken}
            />
          )}
          {sheetHere && !sheetHere.found && paneTab && noteKey && (
            <SheetGone note={tabLabel(paneTab)} onNote={() => leaveSheet(noteKey, false)} />
          )}
          {showEditorHere && paneTab && !sheetHere && createPortal(
            // The note's title: its file's name, which typing here renames.
            // Only the focused pane's is written; the other pane's shows it.
            // Drawn in the note's editor, first in the note.
            <DocTitle
              // Its own key: the html view beside it is keyed by the tab.
              key={`title:${paneTab.id}`}
              ref={focused ? docTitleRef : undefined}
              name={focused ? docName(paneTab) : tabLabel(paneTab)}
              readOnly={!focused || leasedHere}
              focusNow={focused && titleFocus === paneTab.path}
              onFocused={() => setTitleFocus(null)}
              onDraft={focused ? draftTitle : undefined}
              problemOf={focused && paneTab.kind === "file" ? titleProblem : undefined}
              onRename={focused && paneTab.kind === "file" ? renameActiveTo : undefined}
              onEnterBody={focused ? () => editorRef.current?.focusStart() : undefined}
              onPutBack={(sentence) => pushToast("info", sentence)}
            />,
            headSlots[side].title,
          )}
          {showEditorHere && paneTab?.kind === "file" && !sheetHere && createPortal(
            // The note's tags, right below its title, from its frontmatter
            // block (src/tags.ts). Only the focused pane's can be changed,
            // not while another device holds the note, and only in a
            // connected workspace: a folder that isn't has no tags.
            <TagsRow
              key={`tags:${paneTab.id}`}
              head={focused || isMirror ? frontmatter : doc!.head}
              list={tagList}
              readOnly={!focused || leasedHere}
              onSet={focused && !leasedHere && tagRoot ? setActiveTag : undefined}
              onNewTag={() => setTagDialog({ kind: "new", note: paneTab.path })}
              onEditTag={editTagNamed}
              addToken={addTagToken}
              people={focused || isMirror ? activeTagPeople : companionTagPeople}
              auto={rowFacts(paneTab.path)}
            />,
            headSlots[side].tags,
          )}
          {editorHere && (
            // Three wirings, one slot: the live machinery editor (focused),
            // a two-document companion (read-only, promotes on edit), or a
            // same-document mirror (read-only snapshot of the live editor;
            // comment layer off — its rail would accept edits that the next
            // refresh silently discards).
            <Editor
              key={editorKey}
              ref={focused ? editorRef : isMirror ? mirrorEditorRef : companionEditorRef}
              initialMarkdown={
                focused ? initialMarkdown : isMirror ? mirror.content : doc!.contents
              }
              onChange={
                focused
                  ? (md) => onMarkdownChange(editorKey, md)
                  : isMirror
                    ? undefined
                    : onCompanionMarkdownChange
              }
              onSearchState={focused ? setFindInfo : undefined}
              onReady={focused ? restoreActiveScroll : restoreCompanionScroll}
              commentAuthor={commentAuthor}
              commentsVisible={commentsVisible && !isMirror}
              onCommentsCount={focused ? setCommentCount : undefined}
              onRequestShowComments={focused ? showComments : undefined}
              readOnly={paneReadOnly}
              orphans={focused ? mdOrphanOps : undefined}
              // The note's tables open as sheets, and the one this pane
              // shows in the note's place. Every editor of the note knows
              // them all, so each follows its tables through its own text.
              sheets={
                noteKey && paneTab
                  ? {
                      asked: {
                        open: sheets.filter((sheet) => sheet.tabId === paneTab.id).map(({ id, table }) => ({ id, table })),
                        shown: sheetHere?.id ?? null,
                        wrap: sheetWrap,
                      },
                      onReport: (report) => onSheetReport(noteKey, report),
                      onTools: (tools) => setSheetTools(noteKey, tools),
                      onOpen: (table, heading) => openSheet(noteKey, table, heading),
                      onLeave: () => leaveSheet(noteKey, true),
                    }
                  : undefined
              }
              // A mirror shows the active document, so it renders the active
              // widths; a two-document companion carries its own. Only the
              // focused pane writes them back — see tableWidths.ts.
              tableWidths={focused || isMirror ? tableWidths : doc!.tcols}
              onTableWidths={focused ? onTableWidthsChange : undefined}
              // Relative links resolve against the document this pane is
              // showing, so a note in another folder links to its own
              // neighbours correctly, and the pane follows it in its own tab.
              // One whose file can't be opened here is never followed by its
              // path, which may be another's file.
              onOpenLink={(href, link) => openLink(href, side, link)}
              onNotice={(text) => pushToast("info", text)}
              paste={backend.paste}
              links={focused || isMirror ? activeLinks : companionLinks}
              linkRecords={focused || isMirror ? linkRecords : doc!.metaLinks}
              personRecords={focused || isMirror ? personRecords : doc!.metaPeople}
              railPeople={focused || isMirror ? activeRailPeople : companionRailPeople}
              railLinks={focused || isMirror ? activeRailLinks : companionRailLinks}
              railAgents={focused || isMirror ? activeRailAgents : companionRailAgents}
              onSaid={focused || isMirror ? onSaid : undefined}
              onRelinked={
                focused
                  ? (md) => onActiveRelinked(editorKey, md)
                  : isMirror
                    ? undefined
                    : onCompanionRelinked
              }
              onLeaveTop={focused && !leasedHere ? () => docTitleRef.current?.focus() : undefined}
              head={sheetHere ? null : headSlots[side]}
              view={paneDrawn}
              islandPage={backend.islandPage}
            />
          )}
          {previewHere && versionPreview && history && (
            <VersionPreview
              history={history}
              docPath={versionPreview.docPath}
              root={versionPreview.root}
              version={versionPreview.version}
              maker={whoIs(versionPreview.by)}
              deleted={versionPreview.detached === true}
              nowToken={`${historyToken}-${lastEdit?.at}`}
              bannerSlot={side === "left" ? leftBannerSlot : rightBannerSlot}
              onBack={() => setVersionPreview(null)}
              onRestore={() =>
                void restoreVersion(versionPreview.docPath, versionPreview.root, versionPreview.version, versionPreview.by)
              }
              onOpenFile={(path) => void openTab(path)}
              onError={(message) => pushToast("error", message)}
              tagList={tagList}
            />
          )}
          {showHtmlHere && (
            // The sandboxed rendition preview plus its comment layer — see
            // HtmlView. Keyed on the tab so switching documents resets
            // transient comment UI state, while an external regeneration of
            // the SAME rendition just reloads the frame in place. The
            // unfocused pane of a two-document split disables the comment
            // layer; promoting the pane enables it (same-document splits are
            // the active document everywhere, so both panes stay fully live).
            <HtmlView
              key={`${paneTab!.id}`}
              ref={side === "left" ? setLeftHtmlHandle : setRightHtmlHandle}
              htmlContent={paneHtmlContent!}
              threads={focused || !doc ? htmlThreads : doc.threads}
              onThreadsChange={focused || !doc ? onHtmlThreadsChange : noopThreadsChange}
              commentAuthor={commentAuthor}
              railPeople={focused || !doc ? activeRailPeople : companionRailPeople}
              railLinks={focused || !doc ? activeRailLinks : companionRailLinks}
              commentsEnabled={focused || !doc}
              commentsVisible={commentsVisible}
              onRequestShowComments={showComments}
              onToggleComments={toggleComments}
              keysActive={focused}
              controlsSlot={
                effectiveSplit
                  ? side === "left"
                    ? leftToolSlot
                    : rightToolSlot
                  : barToolSlot
              }
              zoom={docZoom}
              onShortcut={runShortcut}
              onFollowLink={(href, newTab) => followLink(href, side, newTab)}
              onOpenCommentLink={(href, link) => openLink(href, side, link)}
              onScrollRatio={side === "left" ? htmlRatioLeft : htmlRatioRight}
              onGesture={
                side === effectiveSplit?.side && !focused
                  ? side === "left"
                    ? promoteLeft
                    : promoteRight
                  : undefined
              }
            />
          )}
          {linkedFromHere && !sheetHere && (
            // The notes that link to this document, at its end: after a
            // note's text, and along the foot of an html page. It comes
            // after both in the pane's column (App.css, .editor-wrap), which
            // is what puts it there. A sheet is the note's table alone.
            <LinkedFrom
              root={workspaceRoot!}
              path={paneTab!.path}
              sections={syncsHere}
              inSection={inSection}
              refreshToken={treeRefreshToken}
              bar={showHtmlHere}
              onOpen={(path, newTab) => followLinker(path, side, newTab)}
            />
          )}
          {paneBoard && (
            <Board
              key={paneBoard.id}
              dir={paneBoard.path}
              list={tagList}
              refreshToken={treeRefreshToken}
              heldBy={boardHeldBy}
              onOpen={(path, behind) => void openFromBoard(path, paneBoard.id, behind)}
              onCardMenu={(path, x, y) => openCardMenu(path, x, y)}
              onSetTag={setBoardTag}
              onMade={(path) => void openFromBoard(path, paneBoard.id, false, true)}
              onShowAsFolder={() => void showAsFolder(paneBoard.path)}
              onGone={(gone) => boardGone(paneBoard.id, gone)}
              onError={(sentence) => pushToast("error", sentence)}
            />
          )}
          {paneTab && paneMissing && !paneBoard && (
            <MissingFileState
              path={paneTab.path}
              onRetry={
                focused || !doc
                  ? () => void loadActiveContent(paneTab)
                  : () => void retryCompanion()
              }
              onCloseTab={() => void closeTab(paneTab.id)}
            />
          )}
          {paneTab && paneUnsupported && !paneMissing && (
            <UnsupportedFileState
              path={paneTab.path}
              onReveal={() => void revealInFinder(paneTab.path)}
              onTrash={() => void deleteEntry(paneTab.path, "file")}
            />
          )}
          {/* Only when NO document is open (the welcome screen). An open note —
              even an empty untitled one — shows the bare editor, like an
              untitled tab in VS Code. */}
          {focused && !activeTab && (
            <ScratchEmptyState
              onNewNote={onNewNote}
              onOpenFile={onPickFile}
              onOpenFolder={onPickFolder}
              onJoinWorkspace={onJoinWorkspace}
            />
          )}
        </div>
      </section>
    );
  };

  // The gear lives in the sidebar's footer whenever the sidebar is showing,
  // so it never sits over the file tree; otherwise it floats bottom-left.
  const settingsMenu = (
    <Settings
      docked={showSidebar}
      theme={theme}
      onTheme={setTheme}
      fullWidth={fullWidth}
      onToggleFullWidth={() => setFullWidth((w) => !w)}
      onNewNote={onNewNote}
      onOpenFile={onPickFile}
      onOpenFolder={onPickFolder}
      onOpenFileNewWindow={ownWindows ? () => void openFileInNewWindow() : undefined}
      onOpenFolderNewWindow={ownWindows ? () => void openFolderInNewWindow() : undefined}
      canCopyWithComments={activeTab != null && !activeNoDoc}
      onCopyWithComments={() => void copyWithComments()}
      update={update}
      onOpenExternal={openExternal}
      onOpenCloud={() => openCloud()}
      onCopyAgentInstructions={copyAgentInstructions}
      cloudAttention={cloudNeedsAttention(cloudStatuses)}
      onOpenVersions={versionStore ? () => setVersionsSettingsOpen(true) : undefined}
      onOpenTags={workspaceRoot ? () => setTagsPageOpen(true) : undefined}
      banners={cloudStatuses.length > 0 ? banners : null}
      onToggleBanners={toggleBanners}
    />
  );

  // The title row's left end: the traffic lights' clearance and the toggles.
  // Over the sidebar it is that column's top row; with no sidebar showing it
  // rides at the start of the tab bar, so the tabs begin after it and the
  // toggles never move. Its gaps drag the window.
  const titleLead = (
    <div
      className={`title-lead${backend.windows ? " clears-window-buttons" : ""}`}
      onMouseDown={dragWindowFromGap}
    >
      {workspaceRoot && (
        <button
          className="title-toggle"
          onClick={() => setSidebarOpen((v) => !v)}
          title={`${sidebarOpen ? "Hide" : "Show"} sidebar (${keys("⌘\\")})`}
          aria-label="Toggle sidebar"
          aria-pressed={sidebarOpen}
        >
          <SidebarIcon />
        </button>
      )}
    </div>
  );

  return (
    <>
    <div
      className={`app ${showSidebar ? "with-sidebar" : ""}`}
      style={{ "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties}
      inert={updateRequired}
    >
      {showSidebar && titleLead}
      {zoomDiagramSvg && (
        <FigureZoom svg={zoomDiagramSvg} onClose={() => setZoomDiagramSvg(null)} />
      )}
      <TabBar
        tabs={tabs}
        activeId={activeId}
        sheets={sheetTabs}
        activeSheetId={frontSheet?.id ?? null}
        onSwitchSheet={(id) => void switchToSheet(id)}
        onCloseSheet={closeSheet}
        dirty={dirty}
        onSwitch={(id) => {
          // A tab chosen is a document wanted, the one in front too.
          if (inDrive) setMainMode("documents");
          void switchToNote(id);
        }}
        onClose={(id) => void closeTab(id)}
        onCloseTabs={(ids, keep) => void closeTabs(ids, keep)}
        onNewNote={onNewNote}
        onReorder={reorderTabs}
        onDragOut={handleTabDragOut}
        onDragOutEnd={handleTabDragEnd}
        onDragOutCancel={handleTabDragCancel}
        fileItems={tabFileItems}
        live={livePaths}
        onStep={goStep}
        steps={{
          back: activeTab?.kind === "file" && !!activeTab.steps?.back.length,
          forward: activeTab?.kind === "file" && !!activeTab.steps?.forward.length,
        }}
        leading={showSidebar ? undefined : titleLead}
        trailing={
          activeTab && !activeNoDoc ? (
            <>
              {/* Who else is in this note: their faces, from the
                  workspace's presence. */}
              <Facepile
                names={hereNow}
                size={22}
                title={`In this note: ${hereNow.join(", ")}`}
                testid="note-facepile"
              />
              {/* Who edited it last and when, which opens its history. */}
              {activeTab.kind === "file" && !frontSheet && lastEdit && history?.keeps(activeTab.path) && (
                <EditedChip at={lastEdit.at} by={lastEdit.by} open={historyFor !== null} onToggle={toggleHistory} />
              )}
              {/* Who can open it, and sharing it: a document in My files or
                  in something shared. */}
              {sharing && cloudForRoot && activeRel !== null && activeTab.kind === "file" && (
                <ShareChip
                  cloud={cloudForRoot}
                  rel={activeRel}
                  onShare={() => setShareTarget({ path: activeTab.path, kind: "file" })}
                />
              )}
              {/* Publishing: a file inside the open workspace only — not an
                  untitled note, not a file from outside (`chipHere`). What
                  follows is the note's, or its page's: a sheet in front
                  has its own bar, and none of these. */}
              {chipHere && activeRel !== null && !frontSheet && (
                <LiveChip
                  cloud={cloudForRoot}
                  absPath={activeTab.path}
                  rel={activeRel}
                  dirty={dirty}
                  onConnect={() => setCloudSetup("connect")}
                  onOpenExternal={openExternal}
                  onOpenPublished={() => openCloud("pages")}
                />
              )}
              {/* One switch for a note's comments and a page's: shown only
                  when the document on screen has some to hide. A sheet of
                  the note shows the note's, so it has the switch too. */}
              {(docView === "md" ? commentCount : htmlThreads.length) > 0 && (
                <CommentsToggle
                  count={docView === "md" ? commentCount : htmlThreads.length}
                  visible={commentsVisible}
                  onToggle={toggleComments}
                />
              )}
              {/* The unsplit html view's controls dock here; split mode moves
                  them into each pane's header, like the MD/HTML switcher. */}
              {!effectiveSplit && <div className="html-tool-slot" ref={setBarToolSlot} />}
              {/* The note's custom view, and plain one tap away; in each
                  pane's header in a split. */}
              {!effectiveSplit && !frontSheet && activeTab.kind === "file" && !activeIsHtmlDoc &&
                noteViewSwitch(activeTab.path, tabLabel(activeTab), activeMarkdown, activeStamp, !leased)}
              {/* Split mode moves the MD/HTML switcher into each pane's
                  header; the bar keeps the split-wide controls. */}
              {!effectiveSplit && !frontSheet && (
                <ViewToggle
                  view={docView}
                  hasMd={!activeIsHtmlDoc}
                  hasHtml={hasHtml}
                  onSelect={(v) => void selectDocView(v)}
                />
              )}
              {effectiveSplit && (
                <SyncScrollToggle
                  on={syncScroll}
                  onToggle={() => setSyncScroll((v) => !v)}
                />
              )}
              <SplitToggle
                active={effectiveSplit != null}
                disabled={!effectiveSplit && !canSplit}
                onToggle={() => void toggleSplit()}
              />
            </>
          ) : null
        }
      />
      {showSidebar && workspaceRoot && sidebarMode === "search" && (
        <WorkspaceSearch
          root={workspaceRoot}
          query={wsQuery}
          onQueryChange={setWsQuery}
          caseSensitive={wsCase}
          onToggleCase={() => setWsCase((v) => !v)}
          onOpenResult={(p, q) => void openResult(p, q)}
          onBackToFiles={() => setSidebarMode("files")}
          focusToken={wsFocusToken}
          tagList={tagList}
          people={workspacePeople ?? NO_PEOPLE}
          bots={workspaceBots}
          me={workspacePeople?.find((p) => p.id === meId) ?? null}
          drive={hasDrive && cloudForRoot ? { side: mainMode, workspace: cloudForRoot.name, onOpen: openFound } : undefined}
        />
      )}
      {showSidebar && libraryDir && sidebarMode === "deleted" && (versionStore || sharing) && (
        <RecentlyDeleted
          history={(versionStore && history) ?? null}
          // The first list's (Library's, when connected), or one
          // section's: each folder with a history has its own list.
          root={deletedFor ?? libraryDir}
          folders={deletedFor ? sectionDeleted : [{ root: libraryDir, files: deletedFiles }]}
          shares={deletedShares}
          onRestoreShare={
            backend.shares && cloudForRoot
              ? async (share) => {
                  await backend.shares?.shareRestore(cloudForRoot.root, share.id);
                  setTreeRefreshToken((t) => t + 1);
                  // `DeletedShare.restored`, ios/DoklinKit — change both.
                  pushToast(
                    "done",
                    share.kind === "team"
                      ? `“${share.name}” is back, for everyone in it.`
                      : `“${share.name}” is back, for everyone it was shared with.`,
                  );
                }
              : undefined
          }
          // Library's list alone: a private library sits beside it.
          unowned={deletedFor ? [] : unowned}
          onTakeOver={backend.shares && cloudForRoot ? takeOverLibrary : undefined}
          onBackToFiles={() => {
            setSidebarMode("files");
            setDeletedFor(null);
          }}
          onOpen={(file, root) => previewDeleted(file, root)}
          onRestored={(path) => {
            setTreeRefreshToken((t) => t + 1);
            pushToast("done", `${basename(path)} is back.`, {
              label: "Open",
              run: () => void openTab(path),
            });
          }}
          onError={(message) => pushToast("error", message)}
        />
      )}
      {showSidebar && workspaceRoot && cloudForRoot && sidebarMode === "notifications" && (
        <Notifications
          root={workspaceRoot}
          unread={cloudForRoot.notifications}
          banners={banners}
          onBackToFiles={() => setSidebarMode("files")}
          onOpen={openNotification}
        />
      )}
      {showSidebar && workspaceRoot && (sidebarMode === "files" || (sidebarMode === "notifications" && !cloudForRoot)) && (
        <Sidebar
          key={treeViewEpoch}
          root={workspaceRoot}
          mode={mainMode}
          onMode={hasDrive ? setMainMode : undefined}
          cloud={cloudForRoot}
          currentPath={activeFilePath ?? activeBoardPath}
          currentTitle={activeTab?.kind === "file" ? activeTab.title : undefined}
          selection={sidebarSelection}
          reveal={revealRequest}
          onRevealTaken={clearRevealRequest}
          clipboard={fileClipboard}
          refreshToken={treeRefreshToken}
          onSelect={selectSidebarEntries}
          onOpenFile={(p) => void openTab(p)}
          onOpenBoard={(dir) => void openBoard(dir)}
          onShowAsBoard={(dir) => setBoardDialog({ dir, asked: null })}
          onShowAsFolder={(dir) => void showAsFolder(dir)}
          menuAt={cardMenu}
          onMenuTaken={() => setCardMenu(null)}
          onRenameCard={retitleCard}
          onOpenNewDocument={(p) => void openNewDocument(p)}
          onOpenFolder={onPickFolder}
          onOpenFilePicker={onPickFile}
          onRevealInFinder={backend.localFiles ? revealInFinder : undefined}
          onDelete={(entries) => void deleteEntries(entries)}
          onMovePath={movePath}
          onCopyEntries={(entries, cut) => void copyEntries(entries, cut)}
          onPasteEntries={(dir) => void pasteEntries(dir)}
          onBringIn={backend.localFiles ? (items, dir) => void bringIn(items, dir) : undefined}
          onSwitchToSearch={() => {
            setSidebarMode("search");
            setWsFocusToken((t) => t + 1);
          }}
          onDragFileToEditor={handleTreeDragToEditor}
          onDropFileToEditor={handleTreeDropToEditor}
          onDragFileCancel={handleTreeDragCancel}
          onResizeWidth={resizeSidebar}
          onOpenCloud={() => openCloud()}
          onOpenPeople={access && cloudForRoot ? () => openCloud("people") : undefined}
          onOpenDevices={access && mayOn(cloudForRoot, "devices.own") ? () => openCloud("devices") : undefined}
          onOpenAgents={access && mayOn(cloudForRoot, "agents.own") ? () => openCloud("agents") : undefined}
          onOpenNotifications={cloudForRoot ? () => setSidebarMode("notifications") : undefined}
          onShare={sharing && cloudForRoot ? (path, kind) => setShareTarget({ path, kind }) : undefined}
          onCopyToMine={cloudForRoot ? (path, kind) => void copyToMine(path, kind) : undefined}
          onConfirmMove={confirmMove}
          onNewLibrary={sharing && mayMakeLibrary(cloudForRoot) ? openNewLibrary : undefined}
          onLibraryPeople={sharing ? (id) => setLibraryDialog({ kind: "people", id }) : undefined}
          onRenameLibrary={sharing ? renameLibrary : undefined}
          onDeleteLibrary={
            sharing
              ? (id) => {
                  const library = libraryOf(cloudForRoot, id);
                  if (library) void deleteShare(library);
                }
              : undefined
          }
          workspaces={myWorkspaces}
          onOpenWorkspace={(root) => void openWorkspace(root)}
          onJoinWorkspace={onJoinWorkspace}
          onStopPublishing={cloudForRoot ? stopPublishing : undefined}
          onCopyLink={(url) => void navigator.clipboard.writeText(url).catch(() => {})}
          onCopyPageLink={cloudForRoot ? (path) => void copyPageLink(path) : undefined}
          onCopyAgentPath={cloudForRoot ? copyAgentPath : undefined}
          onHistory={onHistory}
          onInfo={onInfo}
          onWorkspaceHistory={versionStore ? (dir) => setHistoryRoot(dir ?? libraryDir) : undefined}
          deletedCount={deletedCount}
          onRecentlyDeleted={
            // Without a version store there are still the deleted shares,
            // which the domain keeps.
            versionStore || sharing
              ? (dir) => {
                  setDeletedFor(dir ?? null);
                  setSidebarMode("deleted");
                }
              : undefined
          }
        />
      )}
      {historyRoot && workspaceRoot && versionStore && (
        <WorkspaceHistory
          store={versionStore}
          root={historyRoot}
          onClose={() => setHistoryRoot(null)}
          onRestored={(report, paths) => snapshotRestored(historyRoot, report, paths)}
          onError={(message) => pushToast("error", message)}
        />
      )}
      {infoFor && (
        <InfoDialog
          name={infoFor.path.slice(infoFor.path.lastIndexOf("/") + 1).replace(/\.(md|markdown|mdown|mkd|html)$/i, "")}
          facts={infoFor.facts}
          nameOf={nameOfMember}
          onClose={() => setInfoFor(null)}
        />
      )}
      {shareTarget && cloudForRoot && sharing && (
        <ShareDialog
          key={`${shareTarget.kind}:${shareTarget.path}:${shareTarget.pick ?? ""}`}
          access={sharing.access}
          shares={sharing.shares}
          cloud={cloudForRoot}
          target={shareTarget}
          beforeSharing={async () => {
            await flushPendingAutosave();
            await flushSidecarWrite();
          }}
          onLeaving={(space) => givenUpRef.current.add(`${cloudForRoot.root}/${space.path}`)}
          onClose={() => setShareTarget(null)}
        />
      )}
      {libraryDialog && cloudForRoot && sharing && (
        <LibraryDialog
          key={libraryDialog.kind === "new" ? "new" : libraryDialog.id}
          access={sharing.access}
          shares={sharing.shares}
          cloud={cloudForRoot}
          target={libraryDialog}
          onMade={(library) => {
            // Its list, in view: where the first note in it is made.
            setSidebarOpen(true);
            setSidebarMode("files");
            setTreeRefreshToken((t) => t + 1);
            if (library.path !== "") setRevealRequest({ path: `${cloudForRoot.root}/${library.path}`, kind: "dir" });
          }}
          beforeLeaving={async () => {
            await flushPendingAutosave();
            await flushSidecarWrite();
          }}
          onLeaving={(library) => givenUpRef.current.add(`${cloudForRoot.root}/${library.path}`)}
          onClose={() => setLibraryDialog(null)}
        />
      )}
      {tagDialog?.kind === "new" && (
        <NewTagDialog
          list={tagList}
          forNote={tagDialog.note !== null || tagDialog.file !== undefined}
          forFile={tagDialog.file !== undefined}
          people={
            tagDialog.file
              ? tagDialog.file.people
              : tagDialog.note !== null && tagDialog.note === activeFilePath
                ? activeTagPeople
                : undefined
          }
          onSubmit={async (def, value, person) => {
            const failed =
              (await createTag(def, value, tagDialog.note, person)) ??
              (tagDialog.file && value !== null ? await tagDialog.file.give(def, value, person) : null);
            if (!failed) setTagDialog(null);
            return failed;
          }}
          onClose={() => {
            boardAfterTagRef.current = null;
            setTagDialog(null);
          }}
        />
      )}
      {boardDialog !== null && (
        <ShowAsBoardDialog
          folder={basename(boardDialog.dir)}
          list={tagList}
          asked={boardDialog.asked}
          unvalued={(def) => unvaluedIn(boardDialog.dir, def)}
          onPick={(def, fill) => makeBoard(boardDialog.dir, def, fill)}
          onNewTag={() => {
            boardAfterTagRef.current = boardDialog.dir;
            setBoardDialog(null);
            setTagDialog({ kind: "new", note: null });
          }}
          onClose={() => setBoardDialog(null)}
        />
      )}
      {tagDialog?.kind === "edit" && (
        <EditTagDialog
          key={tagDialog.def.name}
          def={tagDialog.def}
          list={tagList}
          onSave={(edit) => editTag(edit, () => setTagDialog(null))}
          onDelete={async () => {
            const failed = await deleteTag(tagDialog.def.name);
            if (!failed) setTagDialog(null);
            return failed;
          }}
          onClose={() => setTagDialog(null)}
        />
      )}
      {tagsPageOpen && (
        <TagsSettings
          list={tagList}
          connected={tagRoot !== null}
          canEdit={mayOn(cloudForRoot, "work")}
          onCreate={(def) => createTag(def, null, null)}
          onEdit={editTag}
          onDelete={deleteTag}
          onClose={() => setTagsPageOpen(false)}
        />
      )}
      {question && (
        <QuestionPrompt
          question={question}
          onAnswer={(yes) => {
            question.answer(yes);
            setQuestion(null);
          }}
        />
      )}
      {versionsSettingsOpen && versionStore && (
        <VersionsSettings
          store={versionStore}
          root={libraryDir}
          statuses={versionStatuses}
          cloud={cloudForRoot}
          onClose={() => setVersionsSettingsOpen(false)}
        />
      )}
      {savePrompt && (
        <SaveAsPrompt
          dirLabel={
            workspaceRoot && savePrompt.dir.startsWith(workspaceRoot)
              ? `${basename(workspaceRoot)}${savePrompt.dir.slice(workspaceRoot.length)}`
              : savePrompt.dir
          }
          suggested={savePrompt.suggested}
          onCommit={commitSavePrompt}
          onBrowse={(name) => void browseSavePrompt(name)}
          onCancel={() => settleSavePrompt(false)}
        />
      )}
      {unsavedPrompt && <UnsavedPrompt title={unsavedPrompt.title} onAnswer={answerUnsaved} />}
      {inDrive && cloudForRoot && workspaceRoot && (
        <Drive
          root={workspaceRoot}
          meId={cloudForRoot.meId}
          workspace={cloudForRoot.name}
          onOpenDocument={openDriveUse}
          documentPath={driveUsePath}
          onShowDocuments={showDocuments}
          tagList={tagList}
          onNewTag={mayOn(cloudForRoot, "work") ? (file) => setTagDialog({ kind: "new", note: null, file }) : undefined}
          onEditTag={editTagNamed}
          onBackToSearch={backToSearch}
        />
      )}
      <main
        className={`editor-area${inDrive ? " is-behind-drive" : ""}`}
        ref={editorAreaRef}
        onMouseLeave={hoverNone}
      >
        {renderPane("left")}
        {effectiveSplit && (
          <div
            className="split-divider"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize"
            onPointerDown={onDividerPointerDown}
          />
        )}
        {renderPane("right")}
        {historyFor && history && (
          // A right rail beside the document, never over it.
          <HistoryRail
            history={history}
            docPath={historyFor}
            selected={versionPreview && !versionPreview.detached ? versionKey(versionPreview.version) : null}
            whoIs={whoIs}
            onSelect={(version, root) => void previewVersion(version, root)}
            onClose={closeHistory}
            reloadToken={historyToken}
            stamp={lastEdit?.at ?? null}
            onError={(message) => pushToast("error", message)}
          />
        )}
        {tabDrop && (
          <div className="split-drop-overlay" aria-hidden>
            <div
              className={`split-drop-half is-left ${
                tabDrop.side === "left" ? "is-active" : ""
              }`}
            />
            <div
              className={`split-drop-half is-right ${
                tabDrop.side === "right" ? "is-active" : ""
              }`}
            />
          </div>
        )}
      </main>
      {cloudPage && (cloudForRoot || setup) && (
        <CloudPanel
          root={workspaceRoot}
          cloud={cloudForRoot}
          page={cloudPage}
          onPage={setCloudPage}
          integration={cloudIntegration}
          onIntegration={setCloudIntegration}
          agent={cloudAgent}
          onAgent={setCloudAgent}
          onTaggable={() => readDirectory(false)}
          pendingDeletePaths={
            pendingDeletes && pendingDeletes.root === workspaceRoot ? pendingDeletes.paths : []
          }
          pendingAdds={pendingAdds && pendingAdds.root === workspaceRoot ? pendingAdds : null}
          versions={versionStore ? { store: versionStore, statuses: versionStatuses } : null}
          banners={cloudStatuses.length > 0 ? banners : null}
          onToggleBanners={toggleBanners}
          onClose={() => setCloudPage(null)}
          onConnect={() => {
            setCloudPage(null);
            setCloudSetup("connect");
          }}
          onRecover={() => {
            setCloudPage(null);
            setCloudSetup("recover");
          }}
          onRedeem={() => {
            setCloudPage(null);
            setCloudSetup("redeem");
          }}
          onWorkspaceHistory={
            versionStore
              ? () => {
                  setCloudPage(null);
                  setHistoryRoot(libraryDir);
                }
              : undefined
          }
          onOpenFile={(p) => {
            setCloudPage(null);
            void openTab(p);
          }}
          onOpenLink={(url) => {
            setCloudPage(null);
            void openPageLink(url);
          }}
          onOpenExternal={openExternal}
        />
      )}
      {cloudSetup && setup && sync && (
        <CloudSetup
          setup={setup}
          sync={sync}
          mode={cloudSetup}
          root={workspaceRoot}
          moveIntoLibrary={moveIntoLibrary}
          onClose={() => setCloudSetup(null)}
          onConnected={(root, how) => {
            setCloudSetup(null);
            if (how === "join") void openWorkspace(root);
          }}
          onOpen={(root) => {
            setCloudSetup(null);
            void openWorkspace(root);
          }}
        />
      )}
      {removedNotice && (
        <div className="modal-overlay">
          <div
            className="modal cloud-modal"
            role="alertdialog"
            aria-modal="true"
            aria-label="Access removed"
            data-testid="access-removed"
          >
            <div className="modal-header">
              <div className="modal-title">You no longer have access to {removedNotice.name}</div>
            </div>
            <div className="cloud-body">
              <p className="cloud-hint">
                An owner removed this Mac from {removedNotice.name} ({removedNotice.domain}).{" "}
                {removedNotice.deleted
                  ? "Its copy has been deleted from this Mac: the folder, and the history Doklin kept for it."
                  : `It no longer syncs, but Doklin could not delete its folder — ${removedNotice.root}.`}{" "}
                Nothing was deleted in the cloud. To come back, ask an owner for a new invite.
              </p>
              <div className="modal-buttons">
                <button
                  className="modal-btn is-primary"
                  data-testid="access-removed-ok"
                  onClick={() => setRemovedNotice(null)}
                >
                  OK
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <Toasts toasts={toasts} onDismiss={closeToast} />
      {showSidebar ? (
        // The sidebar's footer bar: settings, the folder's deleted
        // files — a count that is here only when there is something in it,
        // which toggles the column between
        // the tree and the list — and, for a connected workspace, its sync
        // in words.
        <div className="side-footer">
          {settingsMenu}
          {showSidebar && workspaceRoot && deletedCount > 0 && !inDrive && (
            <button
              className="side-footer-btn"
              data-testid="recently-deleted-button"
              aria-pressed={sidebarMode === "deleted"}
              aria-label={`Recently deleted (${deletedCount})`}
              title={
                goneLibraries.length + unowned.length > 0
                  ? "Recently deleted — files this folder's history still holds, and private libraries"
                  : "Recently deleted — files this folder's history still holds"
              }
              onClick={() => {
                setDeletedFor(null);
                setSidebarMode((m) => (m === "deleted" && !deletedFor ? "files" : "deleted"));
              }}
            >
              <TrashIcon />
              <span className="side-footer-count">{deletedCount}</span>
            </button>
          )}
          {showSidebar && cloudForRoot && (
            <SyncStatus cloud={cloudForRoot} onOpen={() => openCloud()} />
          )}
        </div>
      ) : (
        settingsMenu
      )}
    </div>
    {updateRequired && update && (
      <UpdateRequired update={update} domains={turnedAwayBy} onOpenExternal={openExternal} />
    )}
    </>
  );
}

/* ---------- Subviews ---------- */

function CloseIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  );
}

// The MD/HTML segmented toggle (right end of the tab bar, and each pane
// header in split mode), for a document that has an html version from
// before custom views: a note with none has no switch (the html that is
// left: docs/custom-views-plan.md). A page with no note shows its markdown
// side disabled.
function ViewToggle({
  view,
  hasMd,
  hasHtml,
  onSelect,
}: {
  view: DocView;
  hasMd: boolean;
  hasHtml: boolean;
  onSelect: (v: DocView) => void;
}) {
  if (!hasHtml) return null;
  return (
    <div className="view-toggle" role="tablist" aria-label="Document view">
      <button
        role="tab"
        aria-selected={view === "md"}
        className={`view-toggle-seg ${view === "md" ? "is-active" : ""}`}
        disabled={!hasMd}
        title={hasMd ? "Markdown" : "No markdown version"}
        onClick={() => onSelect("md")}
      >
        MD
      </button>
      <button
        role="tab"
        aria-selected={view === "html"}
        className={`view-toggle-seg ${view === "html" ? "is-active" : ""}`}
        title="HTML, from before custom views"
        onClick={() => onSelect("html")}
      >
        HTML
      </button>
    </div>
  );
}

// Slim header atop each pane in split mode: the document name, its MD/HTML
// switcher where it has an html version, and a close-pane ✕. The focused pane is tinted — that's where
// typing and find act.
function PaneHeader({
  title,
  focused,
  missing,
  view,
  hasMd,
  hasHtml,
  toolSlotRef,
  viewSwitch,
  onSelectView,
  onClose,
}: {
  title: string;
  focused: boolean;
  missing: boolean;
  view: DocView;
  hasMd: boolean;
  hasHtml: boolean;
  toolSlotRef?: (el: HTMLDivElement | null) => void;
  // The pane's note's custom view switch, when it has a view.
  viewSwitch?: React.ReactNode;
  onSelectView: (v: DocView) => void;
  onClose: () => void;
}) {
  return (
    <div className={`pane-header ${focused ? "is-focused" : ""}`}>
      <span className={`pane-header-title ${missing ? "is-missing" : ""}`} title={title}>
        {title}
      </span>
      {/* An html pane's own controls land here (empty otherwise). */}
      <div className="html-tool-slot" ref={toolSlotRef} />
      {viewSwitch}
      <ViewToggle
        view={view}
        hasMd={hasMd}
        hasHtml={hasHtml}
        onSelect={onSelectView}
      />
      <button
        className="pane-header-close"
        aria-label="Close pane"
        title="Close pane"
        onClick={onClose}
      >
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}

// Tab-bar button that opens/closes the split view: the active document
// opens in a second pane (each pane then picks its own MD/HTML view from
// its header) — VS Code's split-editor semantics.
function SplitToggle({
  active,
  disabled,
  onToggle,
}: {
  active: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      className={`split-toggle ${active ? "is-active" : ""}`}
      aria-pressed={active}
      disabled={disabled}
      title={`${active ? "Close split" : "Split editor right"} (${keys("⌘⇧\\")})`}
      onClick={onToggle}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <line x1="12" y1="4" x2="12" y2="20" />
      </svg>
    </button>
  );
}

// Split-mode chain toggle: scroll both panes together (proportionally), or
// let each pane scroll on its own (the pane under the pointer).
function SyncScrollToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      className={`sync-scroll-toggle ${on ? "is-on" : ""}`}
      aria-pressed={on}
      title={on ? "Sync scroll: on — panes scroll together" : "Sync scroll: off — panes scroll independently"}
      onClick={onToggle}
    >
      {on ? (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
      ) : (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M18.84 12.25l1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M5.17 11.75l-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          <line x1="8" y1="2" x2="8" y2="5" />
          <line x1="2" y1="8" x2="5" y2="8" />
          <line x1="16" y1="19" x2="16" y2="22" />
          <line x1="19" y1="16" x2="22" y2="16" />
        </svg>
      )}
    </button>
  );
}

// Tab-bar control that shows the open document's comment count and toggles
// the whole comment layer (rail, highlights, gutter) on and off. Only
// rendered when the document actually has comments.
function CommentsToggle({
  count,
  visible,
  onToggle,
}: {
  count: number;
  visible: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      className={`comments-toggle ${visible ? "" : "is-off"}`}
      aria-pressed={visible}
      title={visible ? "Hide comments" : `Show comments (${count})`}
      onClick={onToggle}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
      <span className="comments-toggle-count">{count}</span>
    </button>
  );
}

// The in-app Save As prompt (vscode.dev-style quick input), shown instead of
// the native save panel when a workspace fixes the destination folder. Enter
// saves, Esc (or clicking away) cancels; "Choose location…" falls back to the
// native dialog for saving outside the workspace. `.md` is appended
// automatically unless the typed name already has a markdown extension.
function SaveAsPrompt({
  dirLabel,
  suggested,
  onCommit,
  onBrowse,
  onCancel,
}: {
  dirLabel: string;
  suggested: string;
  onCommit: (name: string) => Promise<string | null>;
  onBrowse: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(suggested);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Guards double-submit while an async commit is in flight.
  const busyRef = useRef(false);

  useEffect(() => {
    inputRef.current?.select(); // pre-filled name: typing replaces it wholesale
  }, []);

  const panelRef = useRef<HTMLDivElement>(null);
  useDismiss(onCancel, panelRef);

  const submit = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const err = await onCommit(value);
    busyRef.current = false;
    if (err) {
      setError(err);
      inputRef.current?.focus();
    }
  };

  return (
    <div className="saveas-backdrop">
      <div ref={panelRef} className="saveas-panel" role="dialog" aria-label="Save note">
        <div className="saveas-head">
          <div className="saveas-title">
            Save to <span className="saveas-dir">{dirLabel}</span>
          </div>
          <button className="saveas-close" onClick={onCancel} aria-label="Cancel" title="Cancel">
            <CloseIcon />
          </button>
        </div>
        <div className="saveas-inputwrap">
          <input
            ref={inputRef}
            className="saveas-input"
            type="text"
            value={value}
            autoFocus
            spellCheck={false}
            aria-label="File name"
            aria-invalid={error != null}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
              // App-level shortcuts stay out of the prompt; Esc goes on to
              // close it.
              if (e.key !== "Escape") e.stopPropagation();
            }}
          />
          {!MD_EXT_RE.test(value) && <span className="saveas-ext">.md</span>}
        </div>
        {error && (
          <div className="saveas-error" role="alert">
            {error}
          </div>
        )}
        <div className="saveas-footer">
          <span className="saveas-hint">↩ Save &nbsp;·&nbsp; esc Cancel</span>
          <button className="saveas-browse" onClick={() => onBrowse(value)}>
            Choose location…
          </button>
        </div>
      </div>
    </div>
  );
}

// A yes-or-no before something that changes who can open a document. Enter
// is yes — the user just asked for the move — and Esc or a press outside
// leaves everything as it is. While it is up it owns the keyboard, like the
// save question below.
function QuestionPrompt({ question, onAnswer }: { question: Question; onAnswer: (yes: boolean) => void }) {
  const yesRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    yesRef.current?.focus();
  }, []);

  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(() => onAnswer(false), cardRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return;
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onAnswer]);

  return (
    <div className="modal-overlay">
      <div
        ref={cardRef}
        className="modal unsaved-prompt"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="question-prompt-title"
        aria-describedby="question-prompt-body"
        data-testid="question-prompt"
      >
        <div className="unsaved-prompt-title" id="question-prompt-title">
          {question.title}
        </div>
        <div className="unsaved-prompt-body" id="question-prompt-body">
          {question.body}
        </div>
        <div className="modal-buttons unsaved-prompt-buttons">
          <span className="unsaved-prompt-gap" />
          <button className="modal-btn" data-testid="question-no" onClick={() => onAnswer(false)}>
            Cancel
          </button>
          <button ref={yesRef} className="modal-btn is-primary" data-testid="question-yes" onClick={() => onAnswer(true)}>
            {question.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}

// The question an untitled note raises before its tab closes. The note
// exists nowhere else, so closing is the end of it unless it is saved first.
// Enter saves — the answer that can't lose anything — Esc keeps the note
// open, and ⌘D is Don't Save, as on a macOS save sheet. While it is up it
// owns the keyboard: no app shortcut reaches the note behind it.
function UnsavedPrompt({
  title,
  onAnswer,
}: {
  title: string;
  onAnswer: (choice: UnsavedChoice) => void;
}) {
  const saveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    saveRef.current?.focus();
  }, []);

  // Esc and a press outside are Cancel: the note stays open, nothing lost.
  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(() => onAnswer("cancel"), cardRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return;
      e.stopPropagation();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        onAnswer("discard");
      } else if (e.metaKey || e.ctrlKey) {
        e.preventDefault(); // ⌘W, ⌘S, ⌘N…: nothing while the question is open
      }
    };
    // Capture phase, on the window: ahead of the app's own key handler and
    // of the editor's.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onAnswer]);

  return (
    <div className="modal-overlay">
      <div
        ref={cardRef}
        className="modal unsaved-prompt"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-prompt-title"
        aria-describedby="unsaved-prompt-body"
      >
        <div className="unsaved-prompt-title" id="unsaved-prompt-title">
          Save “{title}” before closing?
        </div>
        <div className="unsaved-prompt-body" id="unsaved-prompt-body">
          This note hasn’t been saved to a file. If you don’t save it, it’s gone once the tab
          closes.
        </div>
        <div className="modal-buttons unsaved-prompt-buttons">
          <button className="modal-btn is-danger-outline" onClick={() => onAnswer("discard")}>
            Don’t Save
          </button>
          <span className="unsaved-prompt-gap" />
          <button className="modal-btn" onClick={() => onAnswer("cancel")}>
            Cancel
          </button>
          <button ref={saveRef} className="modal-btn is-primary" onClick={() => onAnswer("save")}>
            Save…
          </button>
        </div>
      </div>
    </div>
  );
}

// Shown in place of the editor when the active tab's file can't be read.
// Deliberately read-only: typing here could recreate the file at a path that
// may be a momentarily-unmounted drive. Re-activating the tab retries the read.
function MissingFileState({
  path,
  onRetry,
  onCloseTab,
}: {
  path: string;
  onRetry: () => void;
  onCloseTab: () => void;
}) {
  return (
    <div className="missing-file">
      <div className="missing-file-card">
        <div className="missing-file-title">File not found</div>
        <div className="missing-file-path">{path}</div>
        <div className="missing-file-hint">
          It may have been moved, renamed, or be on a disk that isn't mounted.
          Switching back to this tab checks again.
        </div>
        <div className="missing-file-actions">
          <button className="missing-file-btn" onClick={onRetry}>
            Try again
          </button>
          <button className="missing-file-btn" onClick={onCloseTab}>
            Close tab
          </button>
        </div>
      </div>
    </div>
  );
}

// Shown in place of the editor when the active tab's file is not a document
// (a click on a greyed row in the tree opens one). Nothing reads it; it can
// still be found in Finder, or trashed here or with ⌘⌫ like any file.
function UnsupportedFileState({
  path,
  onReveal,
  onTrash,
}: {
  path: string;
  onReveal: () => void;
  onTrash: () => void;
}) {
  return (
    <div className="missing-file" data-testid="unsupported-file">
      <div className="missing-file-card">
        <div className="missing-file-title">Unsupported file format</div>
        <div className="missing-file-path">{path}</div>
        <div className="missing-file-hint">
          Doklin opens markdown and HTML files. You can still rename, move or delete this one.
        </div>
        <div className="missing-file-actions">
          <button className="missing-file-btn" onClick={onReveal}>
            Reveal in Finder
          </button>
          <button className="missing-file-btn" onClick={onTrash} data-testid="unsupported-trash">
            Move to Trash
          </button>
        </div>
      </div>
    </div>
  );
}

function ConflictBanner({
  onReload,
  onKeep,
}: {
  onReload: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="conflict-banner" role="alert">
      {/* Where documents are files on this computer the other version is
          the one on disk; anywhere else it is whatever the workspace now has. */}
      <span className="conflict-banner-text">
        {backend.localFiles ? "This file has changed on disk." : "This document was changed somewhere else."}
      </span>
      <div className="conflict-banner-actions">
        <button className="conflict-banner-btn" onClick={onReload}>
          {backend.localFiles ? "Reload from disk" : "Show that version"}
        </button>
        <button
          className="conflict-banner-btn is-primary"
          onClick={onKeep}
        >
          Keep my version
        </button>
      </div>
    </div>
  );
}

/** A theme in miniature: its canvas, its sheet with two lines of text, and
 *  the accent — painted from that theme's own tokens. */
function ThemeSwatch({ theme }: { theme: ResolvedTheme }) {
  return (
    <span className="settings-swatch-face" data-theme={theme}>
      <span className="settings-swatch-sheet">
        <span className="settings-swatch-line" />
        <span className="settings-swatch-line is-short" />
        <span className="settings-swatch-accent" />
      </span>
    </span>
  );
}

function Settings({
  docked,
  theme,
  onTheme,
  fullWidth,
  onToggleFullWidth,
  onNewNote,
  onOpenFile,
  onOpenFolder,
  onOpenFileNewWindow,
  onOpenFolderNewWindow,
  canCopyWithComments,
  onCopyWithComments,
  update,
  onOpenExternal,
  onOpenCloud,
  onCopyAgentInstructions,
  cloudAttention,
  onOpenVersions,
  onOpenTags,
  banners,
  onToggleBanners,
}: {
  /** In the left column's footer (true) or floating bottom-left. */
  docked: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  fullWidth: boolean;
  onToggleFullWidth: () => void;
  // The File rows: each is shown only where the platform has what it opens
  // (a handler that is not passed is a row that is not there).
  onNewNote?: () => void;
  onOpenFile?: () => void;
  onOpenFolder?: () => void;
  onOpenFileNewWindow?: () => void;
  onOpenFolderNewWindow?: () => void;
  canCopyWithComments: boolean;
  onCopyWithComments: () => void;
  /** Null where the app does not update itself. */
  update: UpdateController | null;
  onOpenExternal: (url: string) => void;
  // Open the Cloud window; `cloudAttention` lights the item (and the gear)
  // when a connected domain's worker is behind this app.
  onOpenCloud: () => void;
  /** Copy the note that tells an agent what Doklin is (`AGENT_INSTRUCTIONS`). */
  onCopyAgentInstructions: () => void;
  cloudAttention: boolean;
  /** Open the Versions settings: the two horizons, the space each store
   *  uses, the export, and the folders whose history outlived them. */
  onOpenVersions?: () => void;
  /** Open the workspace's tags (TagsSettings.tsx); absent with no folder open. */
  onOpenTags?: () => void;
  /** *Show banners*: whether this device says what is new as it comes, in a
   *  toast or a banner of its own. Null with no workspace connected, where
   *  there is nothing to say. */
  banners: boolean | null;
  onToggleBanners: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useDismiss(() => setOpen(false), wrapRef, open);

  // In a window too short for the whole menu it opens at its end, which is
  // beside the gear and has the update that the gear's badge is about.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (open && menu) menu.scrollTop = menu.scrollHeight;
  }, [open]);

  const updateAvailable = update?.phase === "available";
  const hasFileRows =
    onNewNote != null ||
    onOpenFile != null ||
    onOpenFolder != null ||
    onOpenFileNewWindow != null ||
    onOpenFolderNewWindow != null;

  // One badge, two reasons: an app update, or a cloud worker behind it.
  const fabLabel = updateAvailable
    ? "Settings — update available"
    : cloudAttention
      ? "Settings — the cloud worker needs an update"
      : "Settings";

  return (
    <div ref={wrapRef} className={`settings-wrap${docked ? " is-docked" : ""}`}>
      {open && (
        <div ref={menuRef} className="settings-popover" role="menu" aria-label="Settings">
          {hasFileRows && <div className="settings-section-label">File</div>}
          {onNewNote && (
            <button
              role="menuitem"
              className="settings-option"
              onClick={() => {
                setOpen(false);
                onNewNote();
              }}
            >
              <span className="settings-option-check" />
              <span className="settings-option-label">New note</span>
              <span className="settings-option-kbd">{keys("⌘N")}</span>
            </button>
          )}
          {onOpenFile && (
            <button
              role="menuitem"
              className="settings-option"
              onClick={() => {
                setOpen(false);
                onOpenFile();
              }}
            >
              <span className="settings-option-check" />
              <span className="settings-option-label">Open file…</span>
              <span className="settings-option-kbd">{keys("⌘O")}</span>
            </button>
          )}
          {onOpenFolder && (
            <button
              role="menuitem"
              className="settings-option"
              onClick={() => {
                setOpen(false);
                onOpenFolder();
              }}
            >
              <span className="settings-option-check" />
              <span className="settings-option-label">Open folder…</span>
              <span className="settings-option-kbd">{keys("⌘⇧O")}</span>
            </button>
          )}
          {onOpenFileNewWindow && (
            <button
              role="menuitem"
              className="settings-option"
              onClick={() => {
                setOpen(false);
                onOpenFileNewWindow();
              }}
            >
              <span className="settings-option-check" />
              <span className="settings-option-label">Open file in new window…</span>
              <span className="settings-option-kbd">{keys("⌘⌥O")}</span>
            </button>
          )}
          {onOpenFolderNewWindow && (
            <button
              role="menuitem"
              className="settings-option"
              onClick={() => {
                setOpen(false);
                onOpenFolderNewWindow();
              }}
            >
              <span className="settings-option-check" />
              <span className="settings-option-label">Open folder in new window…</span>
              <span className="settings-option-kbd">{keys("⌘⌥⇧O")}</span>
            </button>
          )}
          {canCopyWithComments && (
            <>
              {hasFileRows && <div className="settings-divider" />}
              <div className="settings-section-label">Document</div>
              <button
                role="menuitem"
                className="settings-option"
                onClick={() => {
                  setOpen(false);
                  onCopyWithComments();
                }}
                title="Copy the whole document with CriticMarkup comments intact"
              >
                <span className="settings-option-check" />
                <span className="settings-option-label">Copy with comments</span>
              </button>
            </>
          )}
          {(hasFileRows || canCopyWithComments) && <div className="settings-divider" />}
          <div className="settings-section-label">Cloud</div>
          <button
            role="menuitem"
            className="settings-option"
            data-testid="settings-cloud"
            onClick={() => {
              setOpen(false);
              onOpenCloud();
            }}
          >
            <span className="settings-option-check">
              {cloudAttention ? <span className="settings-option-dot" aria-hidden /> : null}
            </span>
            <span className="settings-option-label">Cloud…</span>
          </button>
          <button
            role="menuitem"
            className="settings-option"
            data-testid="settings-agent-instructions"
            title="A few lines for any agent to keep in its instructions file: Doklin is your knowledge base, and doklin reaches it"
            onClick={() => {
              setOpen(false);
              onCopyAgentInstructions();
            }}
          >
            <span className="settings-option-check" />
            <span className="settings-option-label">Copy instructions for agents</span>
          </button>
          {onOpenTags && (
            <>
              <div className="settings-divider" />
              <div className="settings-section-label">Tags</div>
              <button
                role="menuitem"
                className="settings-option"
                data-testid="settings-tags"
                title="The workspace's tags, their values and what they mean"
                onClick={() => {
                  setOpen(false);
                  onOpenTags();
                }}
              >
                <span className="settings-option-check" />
                <span className="settings-option-label">Tags…</span>
              </button>
            </>
          )}
          {onOpenVersions && (
            <>
              <div className="settings-divider" />
              <div className="settings-section-label">Versions</div>
              <button
                role="menuitem"
                className="settings-option"
                data-testid="settings-versions"
                onClick={() => {
                  setOpen(false);
                  onOpenVersions();
                }}
              >
                <span className="settings-option-check" />
                <span className="settings-option-label">Version history…</span>
              </button>
            </>
          )}
          {banners !== null && (
            <>
              <div className="settings-divider" />
              <div className="settings-section-label">Notifications</div>
              <button
                role="menuitemcheckbox"
                aria-checked={banners}
                className="settings-option"
                data-testid="settings-banners"
                title={`Say so on this ${backend.device} when something is shared with you or you are mentioned. The bell counts either way.`}
                onClick={onToggleBanners}
              >
                <span className="settings-option-check">{banners ? <CheckIcon /> : null}</span>
                <span className="settings-option-label">Show banners</span>
              </button>
            </>
          )}
          <div className="settings-divider" />
          <div className="settings-section-label">Appearance</div>
          {/* Live choices: the menu stays open so the note behind it can be
              read in each one. A swatch is drawn from its own theme's
              tokens: data-theme scopes a palette to any element. */}
          <div className="settings-tiles" role="group" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t}
                role="menuitemradio"
                aria-checked={theme === t}
                className={`settings-tile ${theme === t ? "is-active" : ""}`}
                data-testid={`settings-theme-${t}`}
                onClick={() => onTheme(t)}
              >
                <span className="settings-tile-face" aria-hidden>
                  {t === "system" ? (
                    <>
                      <ThemeSwatch theme="light" />
                      <ThemeSwatch theme="dark" />
                    </>
                  ) : (
                    <ThemeSwatch theme={t} />
                  )}
                </span>
                <span className="settings-tile-name">{THEME_LABEL[t]}</span>
              </button>
            ))}
          </div>
          <button
            role="menuitemcheckbox"
            aria-checked={fullWidth}
            className="settings-option"
            data-testid="settings-full-width"
            title="Let the note fill the window instead of a reading column"
            onClick={onToggleFullWidth}
          >
            <span className="settings-option-check">{fullWidth ? <CheckIcon /> : null}</span>
            <span className="settings-option-label">Full width</span>
          </button>
          {update && <UpdateRows update={update} onOpenExternal={onOpenExternal} onDone={() => setOpen(false)} />}
        </div>
      )}
      <button
        className="settings-fab"
        onClick={() => setOpen((o) => !o)}
        aria-label={fabLabel}
        aria-expanded={open}
        title={fabLabel}
      >
        <GearIcon />
        {(updateAvailable || cloudAttention) && (
          <span className="settings-fab-badge" aria-hidden />
        )}
      </button>
    </div>
  );
}

// The Updates rows of the settings menu: what the app is at, and the one
// click that takes it to the next release.
function UpdateRows({
  update,
  onOpenExternal,
  onDone,
}: {
  update: UpdateController;
  onOpenExternal: (url: string) => void;
  /** Close the menu, for a row that leaves it. */
  onDone: () => void;
}) {
  const updateAvailable = update.phase === "available";
  const updateBusy =
    update.phase === "downloading" || update.phase === "installing";
  const ver = update.current ? `v${update.current}` : "";
  let updateStatusText: string;
  switch (update.phase) {
    case "checking":
      updateStatusText = ver || "Checking for updates…";
      break;
    case "available":
      updateStatusText = `Current: ${ver}`;
      break;
    case "installing":
      updateStatusText = "Restarting…";
      break;
    case "error":
      updateStatusText = ver ? `${ver} · Couldn't check` : "Couldn't check";
      break;
    case "downloading":
      updateStatusText = "";
      break;
    default:
      updateStatusText = ver ? `${ver} · Up to date` : "";
  }

  return (
    <>
      <div className="settings-divider" />
      <div className="settings-section-label">Updates</div>
      {updateAvailable ? (
        <button
          role="menuitem"
          className="settings-option settings-option--update"
          title={
            update.notes || `Install Doklin v${update.latest} and restart`
          }
          onClick={() => void update.install()}
        >
          <span className="settings-option-check">
            <DownloadIcon />
          </span>
          <span className="settings-option-label">
            Update to v{update.latest} &amp; Restart
          </span>
        </button>
      ) : updateBusy ? (
        <div className="settings-option is-progress" aria-live="polite">
          <span className="settings-option-check">
            <DownloadIcon />
          </span>
          <span className="settings-option-label">
            {update.phase === "downloading"
              ? `Downloading… ${Math.round(update.progress * 100)}%`
              : "Installing…"}
          </span>
        </div>
      ) : (
        <button
          role="menuitem"
          className="settings-option"
          disabled={update.phase === "checking"}
          onClick={() => void update.check()}
        >
          <span className="settings-option-check" />
          <span className="settings-option-label">
            {update.phase === "checking" ? "Checking…" : "Check for updates"}
          </span>
        </button>
      )}
      {update.phase === "downloading" && (
        <div className="settings-update-bar" aria-hidden>
          <span style={{ width: `${Math.round(update.progress * 100)}%` }} />
        </div>
      )}
      {updateStatusText && (
        <div
          className="settings-update-status"
          title={update.error ?? undefined}
        >
          {updateStatusText}
        </div>
      )}
      {update.phase === "error" && (
        <button
          role="menuitem"
          className="settings-option"
          onClick={() => {
            onDone();
            onOpenExternal(RELEASES_PAGE);
          }}
        >
          <span className="settings-option-check" />
          <span className="settings-option-label">Download manually…</span>
        </button>
      )}
    </>
  );
}

// The welcome screen shown when no document is open. (An open note, including
// an empty untitled one, shows the bare editor instead — no overlay.)
function ScratchEmptyState({
  onNewNote,
  onOpenFile,
  onOpenFolder,
  onJoinWorkspace,
}: {
  // Each is shown only where the platform has what it opens.
  onNewNote?: () => void;
  onOpenFile?: () => void;
  onOpenFolder?: () => void;
  /** Somebody sent an invite: the one door a new install needs. */
  onJoinWorkspace?: () => void;
}) {
  return (
    <div className="scratch-empty" aria-hidden={false}>
      <div className="scratch-empty-card">
        <div className="scratch-empty-hint">No note open</div>
        <div className="scratch-empty-actions">
          {onNewNote && (
            <button className="scratch-empty-button" onClick={onNewNote}>
              <FileIcon />
              <span>New note</span>
              <span className="scratch-empty-kbd">{keys("⌘N")}</span>
            </button>
          )}
          {onOpenFile && (
            <button className="scratch-empty-button" onClick={onOpenFile}>
              <FileIcon />
              <span>Open file</span>
              <span className="scratch-empty-kbd">{keys("⌘O")}</span>
            </button>
          )}
          {onOpenFolder && (
            <button className="scratch-empty-button" onClick={onOpenFolder}>
              <FolderIcon />
              <span>Open folder</span>
              <span className="scratch-empty-kbd">{keys("⌘⇧O")}</span>
            </button>
          )}
          {onJoinWorkspace && (
            <button className="scratch-empty-button" data-testid="join-workspace" onClick={onJoinWorkspace}>
              <FolderIcon />
              <span>Join a workspace</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- Icons ---------- */

// The tick on a checked settings row ("Full width").
function CheckIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}


function SidebarIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="9" y1="4" x2="9" y2="20" />
    </svg>
  );
}
