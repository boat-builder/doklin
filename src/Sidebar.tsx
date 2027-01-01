import DriveSidebar from "./DriveSidebar";
import { DriveIcon } from "./DriveIcons";
import { SWITCH_DOCUMENTS, SWITCH_DRIVE, SWITCH_LABEL } from "./driveWords";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDismiss } from "./dismiss";
import { BoardIcon } from "./Board";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import { Facepile } from "./Avatar";
import {
  LIBRARY_DIR,
  MY_FILES_DIR,
  SHARED_DIR,
  agentPath,
  documentStem,
  fromLibraryLayout,
  isShare,
  pageUrl,
  placeOf,
  publishedByPath,
  sharedMark,
  toLibraryLayout,
  unreadLabel,
  type CloudSpace,
  type CloudStatus,
  type PublicPage,
} from "./cloud";
import { backend, type FileClipboardPayload, type FileDrag, type TreeNode } from "./backend";
import { keys } from "./keys";

// A file row the app can open (markdown, html, or a bundled pair). Folders and
// documents-only trees are always openable; only "show every file" rows differ.
const isOpenable = (node: TreeNode) => node.kind !== "file" || node.supported !== false;

// One selected explorer row (VS Code-style), file or folder. The selection is
// a list — ⌘-click toggles rows in and out, ⇧-click extends over the visible
// range — whose LAST entry is the primary one (the row acted on most
// recently). Owned by App — the primary entry doubles as the creation context
// for saving an untitled note (it defaults into the selected folder / next to
// the selected file).
export type SidebarSelection = { path: string; kind: "file" | "dir" };

// Nested entries collapse into their selected ancestor: moving, pasting, or
// trashing a folder already takes everything inside it, so acting on a
// selected child again would double-move or double-trash it.
export const pruneNestedSelection = (sels: SidebarSelection[]): SidebarSelection[] =>
  sels.filter(
    (s) =>
      !sels.some(
        (o) => o.kind === "dir" && o.path !== s.path && s.path.startsWith(o.path + "/"),
      ),
  );

// A folder being made: its name row sits at the top of `parentDir`. A
// document is never named here: it is made as "Untitled" and named by its
// title.
type PendingCreate = { parentDir: string };

// An in-progress inline rename: the row at `path` is replaced by a name input.
// `openable: false` (an unsupported file in show-all mode) keeps the row's own
// extension out of the document-extension rules — its name is edited whole.
// `library`: the private library whose heading is the input, by its id: it
// is renamed for everyone in it, where a row's rename moves a file.
type PendingRename = { path: string; kind: "file" | "dir"; openable?: boolean; library?: string };

// A context-menu invocation: where it was opened and what it targets. "root"
// is a right-click on the empty space of a folder that is not connected (its
// one list); "section" is one of a connected workspace's lists — its heading
// or empty space in or under it (`sectionAt`) — whose folder `path` names.
// `space` marks the row of something shared: the folder, or the document.
type MenuTarget = {
  path: string;
  kind: "file" | "dir" | "root" | "section";
  openable?: boolean;
  space?: CloudSpace;
  section?: SectionId;
};
type MenuState = { x: number; y: number; target: MenuTarget };

// One row in a drag (pointer-based move, VS Code-style). HTML5 drag events
// are intercepted by Tauri's native drag-drop handling, so — like the tab bar's
// reorder — this is built on pointer capture instead. A drag carries a SET of
// entries: grabbing a row that's part of the multi-selection drags the whole
// selection; grabbing any other row drags just that row. `openable: false`
// rows still move within the tree, but never tear out into an editor pane.
type DragEntry = { path: string; kind: "file" | "dir"; openable?: boolean };

// The pointer-drag plumbing every row needs, bundled so TreeItem's prop list
// stays readable. `suppressClick` swallows the click that trails a finished
// drag (pointer capture retargets it onto the source row).
type TreeDnd = {
  onPointerDown: (e: React.PointerEvent<HTMLElement>, entry: DragEntry) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  suppressClick: () => boolean;
};

type Props = {
  root: string;
  // Documents or the Drive (docs/drive.md, *What the apps show*): the
  // switch at the top, there while `onMode` is — a workspace with a Drive
  // to show. In Drive the places take the tree's room (DriveSidebar.tsx).
  mode?: SidebarMode;
  onMode?: (mode: SidebarMode) => void;
  // The workspace's cloud status when it is connected (the dot beside its
  // name); null or absent when it is purely local.
  cloud?: CloudStatus | null;
  // The open document, or the folder whose board is open: its row is the
  // active one.
  currentPath: string | null;
  // The title being typed over the open document's name, which its row
  // shows until the file is renamed to it.
  currentTitle?: string;
  selection: SidebarSelection[];
  // What to bring into view: the open document or board each time another
  // becomes active, or a folder asked for from outside the app (`doklin open
  // <folder>`). A folder opens; a board's folder does not. One asked for
  // while the tree is not drawn (in Search, the sidebar hidden) is taken
  // when it is; `onRevealTaken` says it was, and the app then clears it, so
  // a tree drawn again stays as it was left.
  reveal?: { path: string; kind: "file" | "dir" | "board" } | null;
  onRevealTaken?: () => void;
  // The shared file clipboard (null/empty = nothing to paste).
  clipboard: FileClipboardPayload | null;
  refreshToken: number;
  onSelect: (sels: SidebarSelection[]) => void;
  onOpenFile: (path: string) => void;
  // A board folder's row clicked: its board (src/Board.tsx). The tree never
  // opens a board's folder; what is in it is on the board, and *Show as
  // Folder* makes it a folder again.
  onOpenBoard?: (dir: string) => void;
  // A folder's menu: *Show as Board…*, or on a board folder *Show as Folder*.
  onShowAsBoard?: (dir: string) => void;
  onShowAsFolder?: (dir: string) => void;
  // A card right-clicked on a board: this menu for its file, at the
  // pointer, with its board's row brought into view. `onMenuTaken` says it
  // opened; the app then clears it.
  menuAt?: { path: string; x: number; y: number } | null;
  onMenuTaken?: () => void;
  // *Rename…* on a card, which has no row here to rename in: its note,
  // with the title (the file's name) selected.
  onRenameCard?: (path: string) => void;
  // A document just made here: opened with the caret in its title.
  onOpenNewDocument: (path: string) => void;
  // This computer's own files and folders: absent where the platform has no
  // way to them, and then their rows are not shown.
  onOpenFolder?: () => void;
  onOpenFilePicker?: () => void;
  onRevealInFinder?: (path: string) => void;
  onDelete: (entries: SidebarSelection[]) => void;
  // Park entries on the app-wide file clipboard (Cut when `cut`), and paste
  // the clipboard's contents into a destination folder.
  onCopyEntries: (entries: SidebarSelection[], cut: boolean) => void;
  onPasteEntries: (destDir: string) => void;
  // Files dragged in from another app (Finder) and dropped on a folder:
  // copied in. Absent where the platform hands no drags over.
  onBringIn?: (items: FileClipboardPayload["items"], destDir: string) => void;
  // Move/rename `from` to `to` on disk and repoint app state (tabs, watcher…).
  // Resolves to an error message to surface, or null on success.
  onMovePath: (from: string, to: string, kind: "file" | "dir") => Promise<string | null>;
  onSwitchToSearch: () => void;
  // Dragging a FILE row past the tree and over the editor area (the app
  // shows its split drop zones): stream pointer positions, commit the drop,
  // or cancel when the pointer comes back / the drag dies. Folder rows never
  // tear out — only files open in panes.
  onDragFileToEditor?: (path: string, x: number, y: number) => void;
  onDropFileToEditor?: (path: string, x: number, y: number) => void;
  onDragFileCancel?: () => void;
  // Drag-resize of the sidebar itself (right-edge handle); the app owns the
  // width (a CSS variable on the grid) and persists it.
  onResizeWidth?: (w: number) => void;
  // Open the Cloud window — "Cloud…" in the workspace menu. (The footer's
  // sync line is the other way in; App owns the footer.)
  onOpenCloud?: () => void;
  // Who is in the workspace, and its agents — the workspace menu's own
  // doors. Each is offered only when it is passed.
  onOpenPeople?: () => void;
  onOpenDevices?: () => void;
  onOpenAgents?: () => void;
  // The bell beside the workspace's name: the Notifications list
  // (Notifications.tsx), with how many are unread (`cloud.notifications`).
  // Offered only in a connected workspace.
  onOpenNotifications?: () => void;
  // Sharing (a connected workspace): the Share dialog for a folder or a
  // document — one in My files or in something shared, or something shared
  // already — and, for what is shared with this person and is not theirs to
  // move, a copy of their own in My files.
  onShare?: (path: string, kind: "file" | "dir") => void;
  onCopyToMine?: (path: string, kind: "file" | "dir") => void;
  // Asked once before a drag moves anything: false leaves everything where
  // it is. Where a move would let more people see something, this is where
  // the user is told.
  onConfirmMove?: (entries: SidebarSelection[], toDir: string) => Promise<boolean>;
  // Private libraries (a connected workspace). *New library…*: the dialog
  // that makes one, offered where one can be made. And on a library's own
  // heading, by its id: who is in it, a new name for everyone in it — which
  // resolves as `onMovePath` does, to the sentence that refuses the name or
  // null — and deleting it for all of them, asked first.
  onNewLibrary?: () => void;
  onLibraryPeople?: (id: string) => void;
  onRenameLibrary?: (id: string, name: string) => Promise<string | null>;
  onDeleteLibrary?: (id: string) => void;
  // The workspaces this Mac belongs to — the
  // menu lists them, so switching is one click — and the two things the menu
  // does with them: open one, and join another with an invite.
  workspaces?: SidebarWorkspace[];
  onOpenWorkspace?: (root: string) => void;
  onJoinWorkspace?: () => void;
  // Version history for a document — the rail, for any workspace, cloud or
  // not.
  onHistory?: (path: string) => void;
  // When a document was made and last edited, and by whom: in a workspace
  // that syncs.
  onInfo?: (path: string) => void;
  // The first list's whole timeline (Library's, in a connected workspace),
  // a modal — or, with a folder, that section's: each has a history of its
  // own.
  onWorkspaceHistory?: (dir?: string) => void;
  // Files the first list's history holds and its folder does not (Library's
  // in a connected workspace): its menu offers them when there are any. The
  // footer bar's count (App.tsx) is the main way in; this is the second.
  // With a folder, that section's.
  deletedCount?: number;
  onRecentlyDeleted?: (dir?: string) => void;
  // Publishing: stopping a page, and copying a page's public link. Offered
  // only in a connected workspace.
  onStopPublishing?: (page: PublicPage) => void;
  onCopyLink?: (url: string) => void;
  // *Copy link*: a link that opens a file in Doklin, for anybody who can see
  // it — published or not. Offered only in a connected workspace.
  onCopyPageLink?: (path: string) => void;
  // *Copy path*: a file's or a folder's path as `doklin` names it
  // (`agentPath`), for a person to hand an agent. Offered only in a
  // connected workspace.
  onCopyAgentPath?: (path: string) => void;
};

/** A workspace this Mac belongs to, as the menu lists it: where its copy is
 *  on this Mac, and what it is called. */
/** What the sidebar lists: the documents, or the Drive's places. */
export type SidebarMode = "documents" | "drive";

export type SidebarWorkspace = { root: string; name: string; domain: string };

// A press becomes a drag only after moving this far, so plain clicks are untouched.
const DRAG_THRESHOLD_PX = 5;
// Hovering a collapsed folder this long during a drag springs it open.
const AUTO_EXPAND_MS = 550;
// Dragging within this band of the tree's top/bottom edge scrolls it.
const AUTO_SCROLL_ZONE_PX = 28;

const basename = (p: string) => p.split(/[\\/]/).pop() || p;
const dirname = (p: string) => {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
};
// Extensions the tree shows (and hides in labels): markdown documents and
// standalone html renditions. A tree row can also be an md+html pair — the
// backend folds those into one row on the markdown path.
const DOC_EXT_RE = /\.(md|markdown|mdown|mkd|html)$/i;
const HTML_EXT_RE = /\.html$/i;

// "Show all files" — whether the tree lists the whole filesystem (with
// non-documents greyed out) or only openable documents. A view preference, so
// it lives in localStorage and applies to every workspace.
const SHOW_ALL_STORAGE_KEY = "doklin:sidebar-show-all";
const readShowAll = () => {
  try {
    return localStorage.getItem(SHOW_ALL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
};

// The lists of a connected workspace: what everyone has, each private
// library this person is in — by its section's id — what is this person's
// own, and what others shared with them. A folder that is not connected is
// one list, `library`'s.
type SectionId = "library" | "mine" | "shared" | `team:${string}`;
const FIXED_SECTIONS: readonly string[] = ["library", "mine", "shared"];
const isSectionId = (s: string): s is SectionId => FIXED_SECTIONS.includes(s) || s.startsWith("team:");

// A private library as its list is drawn: its section, its folder, and how
// many people are in it.
type TeamList = { id: `team:${string}`; name: string; dir: string; people: number; children: TreeNode[] };

// Why a row syncs nowhere, on its "not synced" mark (`Sections.notSyncedLine`
// on the iPhone, ios/DoklinKit — change both).
const STRAY_LINE = "In no section, so it stays on this Mac — move it into Library or My files";
const UNSHARED_LINE = "Nobody shared this with you, so it stays on this Mac — move it into Library or My files";

// What something shared is keyed by among the rows: a folder by its path, a
// document by its path without an extension — its markdown and its html are
// one row.
const shareKey = (path: string, kind: "file" | "dir") => (kind === "dir" ? path : `${documentStem(path)}\u0000`);

// How the tree was left, per workspace — a view preference kept on this Mac:
// the folders open in it, and the sections folded away. A folder is closed
// until it is opened, so a big workspace starts folded and a folder that
// turns up later (synced, made in Finder) arrives closed; a section shows
// until it is folded. Folders are stored as paths inside the workspace, the
// record keyed by the workspace's.
const TREE_VIEW_STORAGE_KEY = "doklin:sidebar-tree";
type StoredTreeView = { open: string[]; folded: SectionId[] };
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s !== "") : [];
const readAllTreeViews = (): Record<string, StoredTreeView> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TREE_VIEW_STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, StoredTreeView> = {};
    for (const [root, v] of Object.entries(parsed)) {
      if (!v || typeof v !== "object") continue;
      const { open, folded } = v as { open?: unknown; folded?: unknown };
      out[root] = {
        open: strings(open),
        folded: strings(folded).filter(isSectionId),
      };
    }
    return out;
  } catch {
    return {};
  }
};
const writeAllTreeViews = (all: Record<string, StoredTreeView>) => {
  try {
    localStorage.setItem(TREE_VIEW_STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* private mode / quota — the tree still opens and folds for this session */
  }
};
const readTreeView = (root: string) => {
  const v = readAllTreeViews()[root];
  return {
    open: new Set((v?.open ?? []).map((rel) => `${root}/${rel}`)),
    folded: new Set<SectionId>(v?.folded ?? []),
  };
};
const writeTreeView = (root: string, open: Set<string>, folded: Set<SectionId>) => {
  const all = readAllTreeViews();
  const prefix = `${root}/`;
  const rels = [...open].filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  if (rels.length === 0 && folded.size === 0) delete all[root];
  else all[root] = { open: rels, folded: [...folded] };
  writeAllTreeViews(all);
};
// Drop how a workspace's tree was left: the workspace is gone from this Mac.
export const forgetTreeView = (root: string) => {
  const all = readAllTreeViews();
  delete all[root];
  writeAllTreeViews(all);
};
// A folder just connected (App.tsx `moveIntoLibrary`): its files were at
// its top and are in Library now, so each folder its tree had open follows.
export const moveTreeViewIntoLibrary = (root: string) => {
  const all = readAllTreeViews();
  const v = all[root];
  if (!v) return;
  all[root] = { ...v, open: v.open.map(toLibraryLayout) };
  writeAllTreeViews(all);
};
// ONE-TIME (`fromLibraryLayout`, cloud.ts): a folder's `Private` and
// `Restricted` became `My files` and `Shared with me`, so each folder its
// tree had open follows.
export const moveTreeViewFromLibrary = (root: string) => {
  const all = readAllTreeViews();
  const v = all[root];
  if (!v) return;
  all[root] = { ...v, open: v.open.map(fromLibraryLayout) };
  writeAllTreeViews(all);
};
// Something in the tree moved (`from` to `to`, workspace-relative): the
// folders open at or under it are open where it is now.
export const moveTreeViewPath = (root: string, from: string, to: string) => {
  const all = readAllTreeViews();
  const v = all[root];
  if (!v) return;
  const moved = (rel: string) => (rel === from ? to : rel.startsWith(`${from}/`) ? `${to}${rel.slice(from.length)}` : rel);
  all[root] = { ...v, open: v.open.map(moved) };
  writeAllTreeViews(all);
};

// The folders from just under `root` down to `dir`, `dir` included: what has
// to be open for a row inside `dir` to show.
const foldersDownTo = (root: string, dir: string) => {
  const out: string[] = [];
  for (let p = dir; p.startsWith(`${root}/`); ) {
    out.push(p);
    const up = dirname(p);
    if (up === p) break;
    p = up;
  }
  return out;
};

// The open set with the folder at `from` (and the open folders inside it) now
// at `to`: a folder renamed or moved from the tree stays as open as it was.
const movedOpen = (open: Set<string>, from: string, to: string) => {
  const next = new Set<string>();
  for (const p of open) {
    if (p === from) next.add(to);
    else if (p.startsWith(`${from}/`)) next.add(to + p.slice(from.length));
    else next.add(p);
  }
  return next;
};

export default function Sidebar({
  root,
  cloud = null,
  currentPath,
  currentTitle,
  selection,
  reveal = null,
  onRevealTaken,
  clipboard,
  refreshToken,
  onSelect,
  onOpenFile,
  onOpenBoard,
  onShowAsBoard,
  onShowAsFolder,
  menuAt = null,
  onMenuTaken,
  onRenameCard,
  onOpenNewDocument,
  onOpenFolder,
  onOpenFilePicker,
  onRevealInFinder,
  onDelete,
  onCopyEntries,
  onPasteEntries,
  onBringIn,
  onMovePath,
  onSwitchToSearch,
  onDragFileToEditor,
  onDropFileToEditor,
  onDragFileCancel,
  onResizeWidth,
  onOpenCloud,
  onOpenPeople,
  onOpenDevices,
  onOpenAgents,
  onOpenNotifications,
  onShare,
  onCopyToMine,
  onConfirmMove,
  onNewLibrary,
  onLibraryPeople,
  onRenameLibrary,
  onDeleteLibrary,
  workspaces,
  onOpenWorkspace,
  onJoinWorkspace,
  onHistory,
  onInfo,
  onWorkspaceHistory,
  deletedCount = 0,
  onRecentlyDeleted,
  onStopPublishing,
  onCopyLink,
  onCopyPageLink,
  onCopyAgentPath,
  mode = "documents",
  onMode,
}: Props) {
  const inDrive = onMode !== undefined && mode === "drive";
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // The open folders and folded sections, for the workspace they were read
  // for: another root in this window reads its own.
  const [initialView] = useState(() => readTreeView(root));
  const [openDirs, setOpenDirs] = useState<Set<string>>(initialView.open);
  const [folded, setFolded] = useState<Set<SectionId>>(initialView.folded);
  const [viewRoot, setViewRoot] = useState(root);
  if (viewRoot !== root) {
    const view = readTreeView(root);
    setViewRoot(root);
    setOpenDirs(view.open);
    setFolded(view.folded);
  }
  useEffect(() => writeTreeView(viewRoot, openDirs, folded), [viewRoot, openDirs, folded]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<MenuState | null>(null);
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(null);
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  const [showAll, setShowAll] = useState<boolean>(readShowAll);

  const toggleShowAll = useCallback(() => {
    setShowAll((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SHOW_ALL_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* private mode / quota — the toggle still works for this session */
      }
      return next;
    });
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const node = await backend.documents.tree(root, showAll);
      setTree(node);
    } catch (e) {
      setError(String(e));
      setTree(null);
    } finally {
      setLoading(false);
    }
  }, [root, showAll]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshToken]);

  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  // Every folder in the tree, and those of them shown as a board.
  const [dirPaths, boardDirs] = useMemo(() => {
    const dirs = new Set<string>();
    const boards = new Set<string>();
    const walk = (node: TreeNode) => {
      if (node.kind !== "dir") return;
      dirs.add(node.path);
      if (node.board) boards.add(node.path);
      node.children.forEach(walk);
    };
    if (tree) walk(tree);
    return [dirs, boards];
  }, [tree]);
  // The board `path` is on: the topmost board folder that is it or holds
  // it, whose row is where it shows, since the tree never opens a board.
  const boardOf = useCallback(
    (path: string) =>
      foldersDownTo(root, path)
        .reverse()
        .find((dir) => boardDirs.has(dir)) ?? null,
    [root, boardDirs],
  );

  // Open folders — never a board's, nor one inside it.
  const openFolders = useCallback(
    (dirs: string[]) => {
      const shown = dirs.filter((d) => !boardOf(d));
      setOpenDirs((prev) => (shown.every((d) => prev.has(d)) ? prev : new Set([...prev, ...shown])));
    },
    [boardOf],
  );

  // A folder that stops being a board opens: what was on its board shows
  // as its rows (*Show as Folder*, here or on another device).
  const boardsBeforeRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const before = boardsBeforeRef.current;
    boardsBeforeRef.current = boardDirs;
    if (before) openFolders([...before].filter((d) => !boardDirs.has(d) && dirPaths.has(d)));
  }, [boardDirs, dirPaths, openFolders]);

  const toggleOpen = useCallback((path: string) => {
    setOpenDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  /* ---------- Sections ---------- */

  // A connected workspace draws several lists instead of one: Library, what
  // everyone has; a list for each private library this person is in, which
  // only its people have; My files, this person's own — where what they
  // share stays; and Shared with me, what others shared with them, while
  // there is any. On disk they are the folders `Library`, `My files` and
  // `Shared with me` at the top, found however the disk spells them, and
  // each private library's own folder beside those; here they are headings,
  // and those folders have no row of their own. Anything else at the top is
  // in no section — only Finder or an agent puts it there — and is listed
  // after them, while there is any. A folder that is not connected is one
  // list, of everything in it: its `libraryDir` is the folder itself.
  const sectioned = cloud != null;
  // The private libraries, as the status last listed them: the same value
  // until one of them changed, where the status is a new one with every
  // pass. By name, as a person looks for one — the iPhone's tree lists them
  // in the same order (`Sections.libraries`, ios/DoklinKit): change both.
  const teamsSaid = JSON.stringify(
    (cloud?.spaces ?? [])
      .filter((sp) => sp.kind === "team" && sp.path !== "" && sp.deletedAt === null)
      .map((sp) => ({ id: sp.id, name: sp.name, path: sp.path, people: sp.members.length }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.id < b.id ? -1 : 1)),
  );
  const layout = useMemo(() => {
    if (!tree || tree.kind !== "dir") return null;
    if (!sectioned) {
      return {
        library: tree.children,
        teams: [] as TeamList[],
        mine: [],
        shared: [],
        strays: [],
        libraryDir: root,
        mineDir: `${root}/${MY_FILES_DIR}`,
        sharedDir: `${root}/${SHARED_DIR}`,
      };
    }
    const top = (name: string) =>
      tree.children.find(
        (c): c is Extract<TreeNode, { kind: "dir" }> => c.kind === "dir" && c.name.toLowerCase() === name.toLowerCase(),
      ) ?? null;
    const library = top(LIBRARY_DIR);
    const mine = top(MY_FILES_DIR);
    const shared = top(SHARED_DIR);
    const said = JSON.parse(teamsSaid) as { id: string; name: string; path: string; people: number }[];
    // A library whose folder the tree has not read yet is listed all the
    // same, with nothing in it so far.
    const sections = new Set<TreeNode | null>([library, mine, shared]);
    const teams = said.map((team): TeamList => {
      const node = top(team.path);
      sections.add(node);
      return {
        id: `team:${team.id}`,
        name: team.name,
        dir: node?.path ?? `${root}/${team.path}`,
        people: team.people,
        children: node?.children ?? [],
      };
    });
    return {
      library: library?.children ?? [],
      teams,
      mine: mine?.children ?? [],
      shared: shared?.children ?? [],
      strays: tree.children.filter((c) => !sections.has(c) && !c.name.startsWith(".")),
      libraryDir: library?.path ?? `${root}/${LIBRARY_DIR}`,
      mineDir: mine?.path ?? `${root}/${MY_FILES_DIR}`,
      sharedDir: shared?.path ?? `${root}/${SHARED_DIR}`,
    };
  }, [tree, sectioned, root, teamsSaid]);
  const teams = layout?.teams;
  const libraryDir = layout?.libraryDir ?? (sectioned ? `${root}/${LIBRARY_DIR}` : root);
  const mineDir = layout?.mineDir ?? `${root}/${MY_FILES_DIR}`;
  const sharedDir = layout?.sharedDir ?? `${root}/${SHARED_DIR}`;
  // What is shared, by the row each is on this Mac (`shareKey`).
  const shares = useMemo(() => {
    const out = new Map<string, CloudSpace>();
    for (const sp of cloud?.spaces ?? []) {
      if (isShare(sp) && sp.path !== "") {
        out.set(shareKey(`${root}/${sp.path}`, sp.kind === "folder" ? "dir" : "file"), sp);
      }
    }
    return out;
  }, [cloud, root]);
  const shareOf = useCallback(
    (entry: { path: string; kind: "file" | "dir" }) => shares.get(shareKey(entry.path, entry.kind)) ?? null,
    [shares],
  );
  // The mark each of those rows carries, where it carries one.
  const shareMarks = useMemo(() => {
    const out = new Map<string, ShareMark>();
    for (const [key, sp] of shares) {
      const mark = sharedMark(cloud ?? null, sp);
      if (mark) out.set(key, mark);
    }
    return out;
  }, [shares, cloud]);
  const hasMine = (cloud?.spaces ?? []).some((sp) => sp.kind === "private");

  // Which list a path is in; null for one in no section, whose list does not
  // fold. A folder that is not connected is one list.
  const sectionOf = useCallback(
    (path: string): SectionId | null => {
      const within = (dir: string) => path === dir || path.startsWith(`${dir}/`);
      if (!sectioned || within(libraryDir)) return "library";
      if (within(mineDir)) return "mine";
      if (within(sharedDir)) return "shared";
      return teams?.find((team) => within(team.dir))?.id ?? null;
    },
    [sectioned, libraryDir, mineDir, sharedDir, teams],
  );
  const toggleSection = useCallback((id: SectionId) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  // Unfold the list `path` is in, so a row about to show there does.
  const unfoldSectionOf = useCallback(
    (path: string) => {
      const id = sectionOf(path);
      setFolded((prev) => (id && prev.has(id) ? new Set([...prev].filter((s) => s !== id)) : prev));
    },
    [sectionOf],
  );

  // Bring what the app asked for into view: unfold its list and open the
  // folders above it (and a folder itself) once, then scroll to its row as
  // soon as the tree draws it. Opening only once means a folder closed
  // afterwards stays closed. Something the tree never shows (a hidden file,
  // a note outside the workspace) simply never scrolls.
  const revealedRef = useRef<Props["reveal"]>(null);
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!reveal || revealedRef.current === reveal || !tree) return;
    revealedRef.current = reveal;
    onRevealTaken?.();
    const { path, kind } = reveal;
    if (!path.startsWith(`${root}/`)) return;
    // A section's own folder has no row to open.
    const headings = sectioned ? [libraryDir, mineDir, sharedDir, ...(teams ?? []).map((team) => team.dir)] : [];
    openFolders(foldersDownTo(root, kind === "dir" ? path : dirname(path)).filter((dir) => !headings.includes(dir)));
    unfoldSectionOf(path);
    setScrollTarget(boardOf(path) ?? path);
  }, [reveal, tree, root, sectioned, libraryDir, mineDir, sharedDir, teams, openFolders, boardOf, unfoldSectionOf, onRevealTaken]);
  useEffect(() => {
    if (!scrollTarget) return;
    // Its row — or, for a private library's own folder, the heading it is.
    const at = CSS.escape(scrollTarget);
    const row =
      document.querySelector<HTMLElement>(`[data-tree-path="${at}"]`) ??
      document.querySelector<HTMLElement>(`[data-testid="section-team"][data-section-dir="${at}"]`);
    if (!row) return; // not drawn yet: this runs again as the tree changes
    setScrollTarget(null);
    row.scrollIntoView({ block: "nearest" });
  }, [scrollTarget, tree, openDirs, folded]);

  /* ---------- Selection (single, ⌘-toggle, ⇧-range) ---------- */

  // The rows in on-screen order, inside open folders and unfolded lists only
  // — the universe a ⇧-click range spans.
  const visibleEntries = useMemo(() => {
    const out: SidebarSelection[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const c of nodes) {
        out.push({ path: c.path, kind: c.kind });
        if (c.kind === "dir" && !c.board && openDirs.has(c.path)) walk(c.children);
      }
    };
    if (layout) {
      if (!folded.has("library")) walk(layout.library);
      for (const team of layout.teams) if (!folded.has(team.id)) walk(team.children);
      if (!folded.has("mine")) walk(layout.mine);
      if (!folded.has("shared")) walk(layout.shared);
      walk(layout.strays);
    }
    return out;
  }, [layout, openDirs, folded]);

  // The fixed end of a ⇧-click range: the row last plain- or ⌘-clicked.
  const selectionAnchorRef = useRef<string | null>(null);

  // Modifier-aware row selection (VS Code's explorer): plain click selects
  // just this row (and the row goes on to open/toggle); ⌘-click toggles
  // membership; ⇧-click selects the visible range from the anchor. Returns
  // true when the click was a multi-select gesture the row must NOT also act
  // on (multi-selecting shouldn't open files or fold folders).
  const handleRowSelect = useCallback(
    (e: React.MouseEvent, entry: SidebarSelection): boolean => {
      if (e.shiftKey) {
        const anchor = selectionAnchorRef.current;
        const ai = anchor ? visibleEntries.findIndex((v) => v.path === anchor) : -1;
        const bi = visibleEntries.findIndex((v) => v.path === entry.path);
        if (ai !== -1 && bi !== -1) {
          const [lo, hi] = ai <= bi ? [ai, bi] : [bi, ai];
          // Clicked end last = primary, whichever direction the range ran.
          const range = visibleEntries.slice(lo, hi + 1);
          const ordered = ai <= bi ? range : range.reverse();
          onSelect(ordered);
          return true;
        }
        // Anchor (or target) vanished from view — fall through to plain click.
      }
      if (e.metaKey || e.ctrlKey) {
        const rest = selection.filter((s) => s.path !== entry.path);
        onSelect(rest.length === selection.length ? [...selection, entry] : rest);
        selectionAnchorRef.current = entry.path;
        return true;
      }
      selectionAnchorRef.current = entry.path;
      onSelect([entry]);
      return false;
    },
    [visibleEntries, selection, onSelect],
  );

  // The primary selection — the creation context for the header's New Document /
  // New Folder buttons.
  const primarySelection = selection[selection.length - 1] ?? null;

  // Rows a pending Cut would move away: dimmed. Only cut ROOTS dim — children
  // ride along implicitly, VS Code-style.
  const cutPaths = useMemo(
    () =>
      clipboard?.cut
        ? new Set(clipboard.items.map((i) => i.path))
        : new Set<string>(),
    [clipboard],
  );
  const clipboardHasFiles = (clipboard?.items.length ?? 0) > 0;

  /* ---------- Drag-to-move ---------- */

  // Render state: the dragged entries (dim their rows; the grabbed one leads
  // the ghost pill) and the currently valid destination folder (highlights
  // it; root = empty space).
  const [dragging, setDragging] = useState<DragEntry[] | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  // Rows riding the in-flight drag (dimmed in place while the ghost moves).
  const dragPaths = useMemo(
    () => new Set((dragging ?? []).map((en) => en.path)),
    [dragging],
  );
  // Pointer tracking lives in refs — pointermove is high-frequency, and the
  // capturing row's handlers must read fresh values without re-registering.
  const dragRef = useRef<{
    // The grabbed row, then the rest of the dragged set (nested-pruned).
    entry: DragEntry;
    entries: DragEntry[];
    startX: number;
    startY: number;
    moved: boolean;
    cancelled: boolean;
    // True while the pointer is beyond the sidebar over the editor area —
    // the drag belongs to the app's split drop zones, not the tree.
    out: boolean;
  } | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const dropDirRef = useRef<string | null>(null);
  // True while files dragged from another app are over the window.
  const fileDragRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(false);
  const autoScrollRafRef = useRef<number | null>(null);
  const autoExpandRef = useRef<{ path: string; timer: number } | null>(null);
  const openDirsRef = useRef(openDirs);
  useEffect(() => {
    openDirsRef.current = openDirs;
  }, [openDirs]);

  // A drop is valid when it actually moves something: at least one entry
  // isn't already in the destination, and the destination is never inside a
  // dragged folder (a folder can't move into itself or its own subtree).
  const canDrop = useCallback(
    (entries: DragEntry[], toDir: string | null): boolean => {
      if (!toDir) return false;
      // A connected workspace's top holds its sections: nothing is dropped
      // there to be in none.
      if (sectioned && toDir === root) return false;
      if (entries.every((en) => dirname(en.path) === toDir)) return false;
      // Straight under Shared with me is what others shared: nothing is put
      // there by hand, where nobody would have shared it.
      if (sectioned && toDir === sharedDir) return false;
      // What is shared with this person sits where its owner keeps it: it
      // is not theirs to move (they copy it, or leave it).
      if (entries.some((en) => shareOf(en)?.placed === false)) return false;
      return !entries.some(
        (en) =>
          en.kind === "dir" && (toDir === en.path || toDir.startsWith(en.path + "/")),
      );
    },
    [sectioned, root, sharedDir, shareOf],
  );

  // Files from another app land in any folder a document can be made in.
  const canBringIn = useCallback(
    (toDir: string | null): toDir is string =>
      toDir != null && !(sectioned && (toDir === root || toDir === sharedDir)),
    [sectioned, root, sharedDir],
  );

  const setDropState = useCallback((dir: string | null) => {
    dropDirRef.current = dir;
    setDropDir(dir);
  }, []);

  const positionGhost = useCallback((x: number, y: number) => {
    const g = ghostRef.current;
    if (g) g.style.transform = `translate(${x + 14}px, ${y + 16}px)`;
  }, []);

  // The list a point in the tree is in: the last whose top is above it. So
  // the empty space beside a list's rows, before the next heading's line and
  // below the last list is that list's — where it looks to be.
  const sectionAt = useCallback((y: number): HTMLElement | null => {
    const lists = bodyRef.current?.querySelectorAll<HTMLElement>(":scope > .tree-section") ?? [];
    let at: HTMLElement | null = lists[0] ?? null;
    for (const el of lists) {
      if (el.getBoundingClientRect().top > y) break;
      at = el;
    }
    return at;
  }, []);

  // Hit-test the pointer against the tree: a folder row targets that folder, a
  // file row targets its parent, empty tree space targets the folder of the
  // list it is in. Rows dragged within the tree, or files from another app.
  const updateDropTarget = useCallback(
    (x: number, y: number) => {
      const drag = dragRef.current;
      const fromOutside = fileDragRef.current;
      if (!fromOutside && (!drag || !drag.moved || drag.cancelled)) return;
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const row = el?.closest<HTMLElement>("[data-tree-path]") ?? null;
      let toDir: string | null = null;
      let hoveredDir: string | null = null;
      if (row) {
        const p = row.dataset.treePath!;
        if (row.dataset.treeKind === "dir") {
          toDir = p;
          hoveredDir = p;
        } else {
          toDir = row.dataset.treeParent ?? null;
        }
      } else if (el && bodyRef.current?.contains(el)) {
        toDir = sectionAt(y)?.dataset.sectionDir ?? libraryDir;
      }
      const valid = fromOutside ? canBringIn(toDir) : drag != null && canDrop(drag.entries, toDir);
      setDropState(valid ? toDir : null);
      // The system draws the pointer of a drag from another app.
      if (!fromOutside) document.body.classList.toggle("tree-drag-invalid", !valid);

      // Hovering a collapsed folder springs it open after a beat (VS Code-
      // style), so a drag can descend into subtrees closed when it started.
      const pending = autoExpandRef.current;
      if (pending && pending.path !== hoveredDir) {
        window.clearTimeout(pending.timer);
        autoExpandRef.current = null;
      }
      if (hoveredDir && !openDirsRef.current.has(hoveredDir) && !autoExpandRef.current) {
        const path = hoveredDir;
        autoExpandRef.current = {
          path,
          timer: window.setTimeout(() => {
            autoExpandRef.current = null;
            openFolders([path]);
          }, AUTO_EXPAND_MS),
        };
      }
    },
    [libraryDir, sectionAt, canDrop, canBringIn, setDropState, openFolders],
  );

  // Dragging near the tree's top/bottom edge scrolls it (rAF loop, so the
  // scroll keeps going while the pointer rests in the zone). The drop target is
  // re-hit-tested after each scroll step — the row under the pointer changed.
  const startAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current != null) return;
    const step = () => {
      autoScrollRafRef.current = requestAnimationFrame(step);
      const body = bodyRef.current;
      const pt = lastPointRef.current;
      if (!body || !pt) return;
      const r = body.getBoundingClientRect();
      if (pt.x < r.left || pt.x > r.right) return;
      let dy = 0;
      if (pt.y < r.top + AUTO_SCROLL_ZONE_PX) {
        dy = -Math.ceil((r.top + AUTO_SCROLL_ZONE_PX - pt.y) / 6);
      } else if (pt.y > r.bottom - AUTO_SCROLL_ZONE_PX) {
        dy = Math.ceil((pt.y - (r.bottom - AUTO_SCROLL_ZONE_PX)) / 6);
      }
      if (dy !== 0) {
        const before = body.scrollTop;
        body.scrollTop += dy;
        if (body.scrollTop !== before) updateDropTarget(pt.x, pt.y);
      }
    };
    autoScrollRafRef.current = requestAnimationFrame(step);
  }, [updateDropTarget]);

  const clearDragVisuals = useCallback(() => {
    setDragging(null);
    setDropState(null);
    document.body.classList.remove("tree-dragging", "tree-drag-invalid");
    if (autoScrollRafRef.current != null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
    const pending = autoExpandRef.current;
    if (pending) {
      window.clearTimeout(pending.timer);
      autoExpandRef.current = null;
    }
  }, [setDropState]);

  const performDrop = useCallback(
    async (entries: DragEntry[], toDir: string) => {
      const leaving = entries.filter((en) => dirname(en.path) !== toDir);
      if (onConfirmMove && !(await onConfirmMove(leaving, toDir))) return;
      const moved: SidebarSelection[] = [];
      const movedDirs: [from: string, to: string][] = [];
      const errors: string[] = [];
      for (const entry of entries) {
        if (dirname(entry.path) === toDir) continue; // already lives here
        const to = `${toDir}/${basename(entry.path)}`;
        const err = await onMovePath(entry.path, to, entry.kind);
        if (err) errors.push(`"${basename(entry.path)}": ${err}`);
        else {
          moved.push({ path: to, kind: entry.kind });
          if (entry.kind === "dir") movedDirs.push([entry.path, to]);
        }
      }
      if (errors.length === 1) {
        window.alert(`Could not move ${errors[0]}`);
      } else if (errors.length > 1) {
        window.alert(`Could not move:\n${errors.join("\n")}`);
      }
      if (moved.length === 0) return;
      onSelect(moved);
      // Moved folders stay as open as they were, and the destination opens
      // (its list unfolds) so the moved rows are visible where they landed.
      // A list's own folder has no row to open.
      const listDir = toDir === libraryDir || toDir === mineDir || toDir === sharedDir;
      setOpenDirs((prev) => {
        let next = prev;
        for (const [from, to] of movedDirs) next = movedOpen(next, from, to);
        return listDir || next.has(toDir) ? next : new Set([...next, toDir]);
      });
      unfoldSectionOf(toDir);
    },
    [onMovePath, onSelect, onConfirmMove, libraryDir, mineDir, sharedDir, unfoldSectionOf],
  );

  const onRowPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>, entry: DragEntry) => {
      if (e.button !== 0) return; // right-click stays the context menu
      // Grabbing a row inside the multi-selection drags the whole selection
      // (VS Code); any other row drags alone. The grabbed row leads the set —
      // it's the ghost pill's face.
      const inSelection = selection.some((s) => s.path === entry.path);
      const entries =
        inSelection && selection.length > 1
          ? pruneNestedSelection([entry, ...selection.filter((s) => s.path !== entry.path)])
          : [entry];
      dragRef.current = {
        entry,
        entries,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        cancelled: false,
        out: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [selection],
  );

  const onRowPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.cancelled) return;
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD_PX) {
          return;
        }
        drag.moved = true;
        setDragging(drag.entries);
        document.body.classList.add("tree-dragging");
        startAutoScroll();
      }
      lastPointRef.current = { x: e.clientX, y: e.clientY };
      positionGhost(e.clientX, e.clientY);
      // A single FILE dragged past the sidebar's right edge tears out toward
      // the editor area — the app's split drop zones take over; coming back
      // resumes the tree move. (Multi-drags stay tree moves: only one document
      // can open in a pane.)
      const aside = asideRef.current;
      const isOut =
        drag.entries.length === 1 &&
        drag.entries[0].kind === "file" &&
        // A file the app can't open has no document to split beside another.
        drag.entry.openable !== false &&
        onDragFileToEditor != null &&
        aside != null &&
        e.clientX > aside.getBoundingClientRect().right;
      if (isOut !== drag.out) {
        drag.out = isOut;
        if (!isOut) onDragFileCancel?.();
        else {
          setDropState(null); // no tree target while out
          document.body.classList.remove("tree-drag-invalid");
        }
      }
      if (isOut) {
        onDragFileToEditor?.(drag.entry.path, e.clientX, e.clientY);
        return;
      }
      updateDropTarget(e.clientX, e.clientY);
    },
    [startAutoScroll, positionGhost, updateDropTarget, onDragFileToEditor, onDragFileCancel, setDropState],
  );

  const onRowPointerUp = useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag?.moved) return;
    const toDir = dropDirRef.current;
    clearDragVisuals();
    // The click that trails a completed drag must not open/toggle the row.
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    if (drag.out) {
      const pt = lastPointRef.current;
      if (!drag.cancelled && pt) onDropFileToEditor?.(drag.entry.path, pt.x, pt.y);
      else onDragFileCancel?.();
      return;
    }
    if (!drag.cancelled && canDrop(drag.entries, toDir)) {
      void performDrop(drag.entries, toDir!);
    }
  }, [clearDragVisuals, canDrop, performDrop, onDropFileToEditor, onDragFileCancel]);

  const onRowPointerCancel = useCallback(() => {
    const wasOut = dragRef.current?.out === true;
    dragRef.current = null;
    clearDragVisuals();
    if (wasOut) onDragFileCancel?.();
  }, [clearDragVisuals, onDragFileCancel]);

  const suppressRowClick = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return true;
    }
    return false;
  }, []);

  const dnd = useMemo<TreeDnd>(
    () => ({
      onPointerDown: onRowPointerDown,
      onPointerMove: onRowPointerMove,
      onPointerUp: onRowPointerUp,
      onPointerCancel: onRowPointerCancel,
      suppressClick: suppressRowClick,
    }),
    [onRowPointerDown, onRowPointerMove, onRowPointerUp, onRowPointerCancel, suppressRowClick],
  );

  // Esc abandons an in-flight drag; the pointerup that follows is inert.
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const drag = dragRef.current;
      if (drag) drag.cancelled = true;
      if (drag?.out) onDragFileCancel?.();
      clearDragVisuals();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dragging, clearDragVisuals, onDragFileCancel]);

  // If the sidebar unmounts mid-drag (mode switch), don't leave the document
  // stuck with drag cursor classes.
  useEffect(
    () => () => {
      document.body.classList.remove("tree-dragging", "tree-drag-invalid");
      if (autoScrollRafRef.current != null) cancelAnimationFrame(autoScrollRafRef.current);
      if (autoExpandRef.current) window.clearTimeout(autoExpandRef.current.timer);
    },
    [],
  );

  // Files dragged in from another app (Finder): the tree's own drop targets,
  // and on the drop they are copied in. The handler is the render's latest,
  // so the subscription outlives the renders a drag causes.
  const onFileDragRef = useRef<((drag: FileDrag) => void) | null>(null);
  useEffect(() => {
    // In Drive, files dragged in are the Drive's to take (DriveView.tsx).
    onFileDragRef.current = onBringIn && !inDrive
      ? (drag) => {
          if (drag.type !== "leave") {
            fileDragRef.current = true;
            lastPointRef.current = { x: drag.x, y: drag.y };
            updateDropTarget(drag.x, drag.y);
          }
          if (drag.type === "over") return startAutoScroll();
          const toDir = dropDirRef.current;
          fileDragRef.current = false;
          clearDragVisuals();
          if (drag.type === "drop" && toDir && drag.items.length > 0) onBringIn(drag.items, toDir);
        }
      : null;
  });
  const bringsIn = onBringIn != null && !inDrive;
  useEffect(() => {
    if (!bringsIn) return;
    return backend.localFiles?.onFileDrag((drag) => onFileDragRef.current?.(drag));
  }, [bringsIn]);

  /* ---------- Create & rename ---------- */

  // Where something new is made for `wantedDir`, opened (with the folders
  // above it, and its list) so what is made there shows — on its board, for
  // a board's folder, which stays shut. Nothing is made straight under
  // Shared with me: nobody would have shared it.
  const makeRoomIn = useCallback(
    (wantedDir: string): string => {
      const parentDir = sectioned && wantedDir === sharedDir ? libraryDir : wantedDir;
      setCtxMenu(null);
      setMenuOpen(false);
      setPendingRename(null); // one inline input at a time
      // A list's own folder has no row to open.
      const lists = new Set([libraryDir, mineDir, sharedDir, ...(teams ?? []).map((team) => team.dir)]);
      openFolders(foldersDownTo(root, parentDir).filter((d) => !lists.has(d)));
      unfoldSectionOf(parentDir);
      return parentDir;
    },
    [root, sectioned, libraryDir, mineDir, sharedDir, teams, openFolders, unfoldSectionOf],
  );

  // New Folder: its name row, at the top of the folder. A board shows no
  // folders, so one asked for on a board is made beside it.
  const startNewFolder = useCallback(
    (wantedDir: string) => {
      const board = boardOf(wantedDir);
      setPendingCreate({ parentDir: makeRoomIn(board ? dirname(board) : wantedDir) });
    },
    [boardOf, makeRoomIn],
  );

  // New Document: "Untitled" in the folder (else "Untitled 2", and so on),
  // opened with the caret in its title. A document's name is either of its
  // versions', so a name with an html file is taken too.
  const newDocument = useCallback(
    async (wantedDir: string) => {
      const dir = makeRoomIn(wantedDir);
      setPendingCreate(null);
      let path = "";
      for (let n = 1; !path; n++) {
        const stem = `${dir}/${n === 1 ? "Untitled" : `Untitled ${n}`}`;
        const taken = await Promise.all(
          [`${stem}.md`, `${stem}.html`].map((p) => backend.documents.exists(p).catch(() => false)),
        );
        if (!taken.some(Boolean)) path = `${stem}.md`;
      }
      try {
        await backend.documents.create(path, "file");
      } catch (e) {
        window.alert(String(e));
        return;
      }
      await refresh();
      onSelect([{ path, kind: "file" }]);
      onOpenNewDocument(path);
    },
    [makeRoomIn, refresh, onSelect, onOpenNewDocument],
  );

  // Where "New Document" / "New Folder" (and Paste) land for a given target:
  // inside a folder, next to a file, in a list's folder for its empty space,
  // in the first list's with nothing selected — and in Library for anything
  // that would land at a connected workspace's top, where it would be in no
  // section.
  const createDirFor = useCallback(
    (target: { path: string; kind: "file" | "dir" | "root" | "section" } | null) => {
      const dir =
        !target || target.kind === "root" ? libraryDir : target.kind === "file" ? dirname(target.path) : target.path;
      return dir === root ? libraryDir : dir;
    },
    [root, libraryDir],
  );
  // Where a list heading's buttons make something: where the selection says
  // when it is in that list, else at the list's top — a heading never makes
  // into another list.
  const createDirIn = useCallback(
    (listDir: string) => {
      const dir = createDirFor(primarySelection);
      return dir === listDir || dir.startsWith(`${listDir}/`) ? dir : listDir;
    },
    [createDirFor, primarySelection],
  );

  // Commit the new folder's name. Returns an error message to show under the
  // input, or null on success (the row closes).
  const commitCreate = useCallback(
    async (rawName: string): Promise<string | null> => {
      const pc = pendingCreate;
      if (!pc) return null;
      const name = rawName.trim();
      if (!name) return "A name is required.";
      if (/[/\\:]/.test(name)) return "Names can't contain /, \\ or :";
      if (name.startsWith(".")) return "Names can't start with a dot.";
      const path = `${pc.parentDir}/${name}`;
      try {
        await backend.documents.create(path, "dir");
      } catch (e) {
        return String(e);
      }
      setPendingCreate(null);
      await refresh();
      onSelect([{ path, kind: "dir" }]);
      return null;
    },
    [pendingCreate, refresh, onSelect],
  );

  const cancelCreate = useCallback(() => setPendingCreate(null), []);

  const startRename = useCallback((target: PendingRename) => {
    setCtxMenu(null);
    setMenuOpen(false);
    setPendingCreate(null); // one inline input at a time
    setPendingRename(target);
  }, []);

  // Commit the inline rename. Same contract as commitCreate: an error message
  // keeps the input open with the message under it, null closes it. The tree
  // hides document extensions, so the input edits the stem and the original
  // extension is carried over unless a document extension was typed.
  const commitRename = useCallback(
    async (rawName: string): Promise<string | null> => {
      const pr = pendingRename;
      if (!pr) return null;
      const name = rawName.trim();
      if (!name) return "A name is required.";
      if (/[/\\:]/.test(name)) return "Names can't contain /, \\ or :";
      if (name.startsWith(".")) return "Names can't start with a dot.";
      // A private library is renamed for everyone in it, by the domain: its
      // folder here follows, under whatever name this device can give it.
      if (pr.library !== undefined) {
        const called = teams?.find((team) => team.id === `team:${pr.library}`)?.name;
        const err = name === called || !onRenameLibrary ? null : await onRenameLibrary(pr.library, name);
        if (err) return err;
        setPendingRename(null);
        return null;
      }
      const oldName = basename(pr.path);
      let newName = name;
      // Unsupported files show (and rename) their full name, extension
      // included — the document-extension rules would turn "photo.png" into
      // "photo.png.md".
      if (pr.openable !== false && pr.kind === "file" && !DOC_EXT_RE.test(name)) {
        newName = `${name}${oldName.match(DOC_EXT_RE)?.[0] ?? ".md"}`;
      }
      if (newName === oldName) {
        setPendingRename(null); // nothing changed
        return null;
      }
      const to = `${dirname(pr.path)}/${newName}`;
      const err = await onMovePath(pr.path, to, pr.kind);
      if (err) return err;
      setPendingRename(null);
      if (pr.kind === "dir") setOpenDirs((prev) => movedOpen(prev, pr.path, to));
      onSelect([{ path: to, kind: pr.kind }]);
      return null;
    },
    [pendingRename, onMovePath, onSelect, teams, onRenameLibrary],
  );

  const cancelRename = useCallback(() => setPendingRename(null), []);

  const openRowMenu = useCallback(
    (e: React.MouseEvent, target: { path: string; kind: "file" | "dir"; openable?: boolean }) => {
      e.preventDefault();
      e.stopPropagation();
      // Right-click selects, like VS Code — but keeps a multi-selection when
      // the target is already part of it (the menu then acts on the whole set).
      if (!selection.some((s) => s.path === target.path)) {
        selectionAnchorRef.current = target.path;
        onSelect([{ path: target.path, kind: target.kind }]);
      }
      const space = target.openable === false ? undefined : (shareOf(target) ?? undefined);
      setCtxMenu({ x: e.clientX, y: e.clientY, target: { ...target, space } });
    },
    [selection, onSelect, shareOf],
  );

  // A card's menu, asked for from its board: the file selected, as a
  // right-click on its row would, and its board's row brought into view.
  useEffect(() => {
    if (!menuAt || !tree) return;
    onMenuTaken?.();
    const { path, x, y } = menuAt;
    if (!path.startsWith(`${root}/`)) return;
    openFolders(
      foldersDownTo(root, dirname(path)).filter((dir) => !(sectioned && [libraryDir, mineDir, sharedDir].includes(dir))),
    );
    unfoldSectionOf(path);
    setScrollTarget(boardOf(path) ?? path);
    selectionAnchorRef.current = path;
    onSelect([{ path, kind: "file" }]);
    const target = { path, kind: "file" as const, openable: true };
    setCtxMenu({ x, y, target: { ...target, space: shareOf(target) ?? undefined } });
  }, [menuAt, tree, root, sectioned, libraryDir, mineDir, sharedDir, openFolders, boardOf, unfoldSectionOf, onMenuTaken, onSelect, shareOf]);

  const rootName = useMemo(() => basename(root), [root]);

  // Who else is editing what, by absolute path — the faces on a file's row.
  const presenceByPath = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const p of cloud?.presence ?? []) {
      if (!p.path) continue;
      const abs = `${root}/${p.path}`;
      out.set(abs, [...(out.get(abs) ?? []), p.name]);
    }
    return out;
  }, [cloud, root]);
  // The documents with a page, by absolute path.
  const publishedByAbs = useMemo(() => {
    const out = new Map<string, PublicPage>();
    for (const [rel, page] of publishedByPath(cloud)) out.set(`${root}/${rel}`, page);
    return out;
  }, [cloud, root]);
  const showCreateInLibrary = pendingCreate?.parentDir === libraryDir;
  const libraryFolded = sectioned && folded.has("library");
  const showCreateInMine = sectioned && pendingCreate?.parentDir === mineDir;
  // The private library whose list a heading or its empty space names.
  const teamOf = useCallback((section: string | null | undefined) => teams?.find((team) => team.id === section) ?? null, [teams]);

  const ctxItems: ContextMenuItem[] = useMemo(() => {
    if (!ctxMenu) return [];
    const { target } = ctxMenu;
    const isRow = target.kind === "file" || target.kind === "dir";
    // A right-click on a row that's part of a multi-selection acts on the
    // whole set, with only the operations that make sense for many rows at
    // once (per-document items like Rename need a single target).
    if (isRow && selection.length > 1 && selection.some((s) => s.path === target.path)) {
      // Something shared is not cut or trashed with the rows beside it: it
      // is deleted for everyone, or left, on its own and asked first.
      const movable = selection.filter((s) => !shareOf(s));
      return [
        { label: "Cut", disabled: movable.length === 0, onClick: () => onCopyEntries(movable, true) },
        { label: "Copy", onClick: () => onCopyEntries([...selection], false) },
        { label: "Delete", danger: true, disabled: movable.length === 0, onClick: () => onDelete(movable) },
      ];
    }
    // A row straight under Shared with me offers no New Document, New
    // Folder or Paste: see `makeRoomIn`.
    const underShared = sectioned && createDirFor(target) === sharedDir;
    const items: ContextMenuItem[] = [];
    if (!underShared) {
      items.push(
        { label: "New Document", onClick: () => void newDocument(createDirFor(target)) },
        { label: "New Folder…", onClick: () => startNewFolder(createDirFor(target)) },
      );
    }
    // How a folder is shown, for everyone who can open it. A list's own
    // folder is never a board: its heading isn't a row.
    if (target.kind === "dir") {
      const dir = target.path;
      if (boardDirs.has(dir) && onShowAsFolder) items.push({ label: "Show as Folder", onClick: () => onShowAsFolder(dir) });
      else if (!boardDirs.has(dir) && onShowAsBoard) items.push({ label: "Show as Board…", onClick: () => onShowAsBoard(dir) });
    }
    if (onRevealInFinder) {
      items.push({
        label: "Reveal in Finder",
        onClick: () => onRevealInFinder(target.kind === "root" ? root : target.path),
      });
    }
    // A private library's own heading: who is in it, and its name. Its
    // history and its deleted files follow with the other sections'.
    const library = target.kind === "section" ? teamOf(target.section) : null;
    const libraryId = library?.id.slice("team:".length);
    if (library && libraryId !== undefined) {
      if (onLibraryPeople) items.push({ label: "People…", onClick: () => onLibraryPeople(libraryId) });
      if (onRenameLibrary) {
        items.push({ label: "Rename…", onClick: () => startRename({ path: library.dir, kind: "dir", library: libraryId }) });
      }
    }
    // A file in one of the workspace's sections has a link of its own: it
    // opens in Doklin for whoever can see it, wherever it is clicked. One in
    // no section has none.
    if (
      target.kind === "file" &&
      target.openable !== false &&
      cloud &&
      onCopyPageLink &&
      target.path.startsWith(`${root}/`) &&
      placeOf(cloud, target.path.slice(root.length + 1)).kind !== "nowhere"
    ) {
      items.push({ label: "Copy link", onClick: () => onCopyPageLink(target.path) });
    }
    // Its path as an agent's `doklin` names it — a folder's too, which an
    // agent can list, search in and publish.
    const forAgent =
      isRow &&
      target.openable !== false &&
      cloud &&
      onCopyAgentPath &&
      target.path.startsWith(`${root}/`)
        ? agentPath(cloud, target.path.slice(root.length + 1), target.kind === "dir")
        : null;
    if (forAgent && onCopyAgentPath) {
      items.push({ label: "Copy path", onClick: () => onCopyAgentPath(forAgent) });
    }
    // A document's history, connected or not.
    if (target.kind === "file" && target.openable !== false && onHistory && backend.history?.keeps(target.path)) {
      items.push({ label: "Version history…", onClick: () => onHistory(target.path) });
    }
    if (target.kind === "file" && target.openable !== false && onInfo) {
      items.push({ label: "Info…", onClick: () => onInfo(target.path) });
    }
    // Who can open it. A folder or a document in My files, or in something
    // shared, is shared where it is; what is in Library is everyone's
    // already. Something shared with this person, which is not theirs to
    // move, can be copied into their own files.
    if (sectioned && (target.kind === "file" || target.kind === "dir") && target.openable !== false) {
      const { path, kind } = target;
      const place = path.startsWith(`${root}/`) ? placeOf(cloud, path.slice(root.length + 1)).kind : "nowhere";
      if (onShare && (place === "mine" || place === "team" || place === "share")) {
        items.push({ label: "Share…", onClick: () => onShare(path, kind) });
      }
      if (onCopyToMine && target.space?.placed === false && hasMine) {
        items.push({ label: "Copy to My files", onClick: () => onCopyToMine(path, kind) });
      }
    }
    // The first list's whole history — where "put it back to Tuesday" is
    // asked from: on Library's heading in a connected workspace, on the
    // empty space of a folder that is not. Each other section has a history
    // of its own, asked for on it.
    const libraryTarget = sectioned
      ? target.kind === "section" && target.section === "library"
      : target.kind === "root";
    // …and so has a private library, asked for on its heading.
    const team = library;
    const ownHistory = target.space?.kind === "folder" || (target.kind === "section" && (target.section === "mine" || team !== null));
    if (libraryTarget && onWorkspaceHistory) {
      items.push({ label: sectioned ? "Library history…" : "Folder history…", onClick: () => onWorkspaceHistory() });
    }
    if (ownHistory && onWorkspaceHistory) {
      items.push({
        label: target.space ? "Folder history…" : team ? `${team.name} history…` : "My files history…",
        onClick: () => onWorkspaceHistory(target.path),
      });
    }
    if (libraryTarget && onRecentlyDeleted && deletedCount > 0) {
      items.push({ label: `Recently deleted (${deletedCount})`, onClick: () => onRecentlyDeleted() });
    }
    // A private library is made beside Library, so Library's heading is
    // where one is asked for.
    if (libraryTarget && sectioned && onNewLibrary) {
      items.push({ label: "New Private Library…", onClick: () => onNewLibrary() });
    }
    if (ownHistory && onRecentlyDeleted) {
      items.push({ label: "Recently deleted…", onClick: () => onRecentlyDeleted(target.path) });
    }
    // Publishing: a published note offers its link and its stop here —
    // publishing one is the pill's job. Only a document has a page.
    const page = cloud && target.kind === "file" ? publishedByAbs.get(target.path) ?? null : null;
    if (cloud && page) {
      if (onCopyLink) items.push({ label: "Copy public link", onClick: () => onCopyLink(pageUrl(cloud, page)) });
      if (onStopPublishing) {
        items.push({ label: "Stop publishing", danger: true, onClick: () => onStopPublishing(page) });
      }
    }
    // Cut/Copy/Paste, VS Code's explorer trio. Paste lands where New Document
    // would (`createDirFor`) — and stays visible-but-disabled while the
    // clipboard is empty. Something shared with this person is copied, never
    // cut: where it sits is its owner's to say.
    if (target.kind === "file" || target.kind === "dir") {
      const entry: SidebarSelection = { path: target.path, kind: target.kind };
      if (target.space?.placed !== false) items.push({ label: "Cut", onClick: () => onCopyEntries([entry], true) });
      items.push({ label: "Copy", onClick: () => onCopyEntries([entry], false) });
    }
    if (!underShared) {
      items.push({
        label: "Paste",
        disabled: !clipboardHasFiles,
        onClick: () => onPasteEntries(createDirFor(target)),
      });
    }
    if (target.kind === "file" || target.kind === "dir") {
      const kind = target.kind;
      // A card: a file on a board, which has no row to rename in.
      const card = kind === "file" && boardOf(dirname(target.path)) !== null;
      if (!card) {
        items.push({
          label: "Rename…",
          onClick: () => startRename({ path: target.path, kind, openable: target.openable }),
        });
      } else if (onRenameCard) {
        items.push({ label: "Rename…", onClick: () => onRenameCard(target.path) });
      }
      // Something shared is deleted for everyone it is shared with by
      // whoever keeps it, and left by anyone else: the app asks first.
      items.push({
        label: !target.space ? "Delete" : target.space.placed ? "Delete for everyone…" : "Leave…",
        danger: true,
        onClick: () => onDelete([{ path: target.path, kind }]),
      });
    }
    if (libraryId !== undefined && onDeleteLibrary) {
      items.push({ label: "Delete library…", danger: true, onClick: () => onDeleteLibrary(libraryId) });
    }
    return items;
  }, [
    ctxMenu,
    selection,
    clipboardHasFiles,
    shareOf,
    hasMine,
    sectioned,
    sharedDir,
    newDocument,
    startNewFolder,
    startRename,
    createDirFor,
    onRevealInFinder,
    onDelete,
    onCopyEntries,
    onPasteEntries,
    root,
    cloud,
    onHistory,
    onInfo,
    onWorkspaceHistory,
    onRecentlyDeleted,
    deletedCount,
    publishedByAbs,
      onStopPublishing,
    onCopyLink,
    onCopyPageLink,
    onCopyAgentPath,
    onShare,
    onCopyToMine,
    onNewLibrary,
    onLibraryPeople,
    onRenameLibrary,
    onDeleteLibrary,
    teamOf,
    boardDirs,
    boardOf,
    onShowAsBoard,
    onShowAsFolder,
    onRenameCard,
  ]);

  // Right-edge drag handle: the app owns the width (grid CSS variable);
  // this just streams clamped pointer positions while the handle is held.
  const onResizePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0 || !onResizeWidth) return;
      e.preventDefault();
      const aside = asideRef.current;
      if (!aside) return;
      const left = aside.getBoundingClientRect().left;
      const onMove = (ev: PointerEvent) => onResizeWidth(ev.clientX - left);
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        document.body.classList.remove("sidebar-resizing");
      };
      document.body.classList.add("sidebar-resizing");
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [onResizeWidth],
  );

  // The new folder's name input at the top of a section's list.
  const createRow = pendingCreate && (
    <NameRow
      depth={0}
      icon={<NewFolderIcon />}
      placeholder="Folder name"
      ariaLabel="New folder"
      onCommit={commitCreate}
      onCancel={cancelCreate}
    />
  );
  // A top-level row of one of the lists. `loose` is why the row is in no
  // section and so syncs nowhere — under Shared with me and shared by
  // nobody, anything at the workspace's top — or null when it is in one.
  const sectionDirs = [libraryDir, mineDir, sharedDir];
  const renderItem = (child: TreeNode, parentDir: string, loose: string | null) => (
    <TreeItem
      key={child.path}
      node={child}
      depth={0}
      parentDir={parentDir}
      currentPath={currentPath}
      currentTitle={currentTitle}
      selection={selection}
      cutPaths={cutPaths}
      openDirs={openDirs}
      pendingCreate={pendingCreate}
      pendingRename={pendingRename}
      dragPaths={dragPaths}
      dropDir={dropDir != null && sectionDirs.includes(dropDir) ? null : dropDir}
      dnd={dnd}
      presence={presenceByPath}
      published={publishedByAbs}
      shares={shares}
      shareMarks={shareMarks}
      loose={loose}
      synced={sectioned}
      onToggle={toggleOpen}
      onOpenFile={onOpenFile}
      onOpenBoard={onOpenBoard}
      onRowClick={handleRowSelect}
      onRowMenu={openRowMenu}
      onCommitCreate={commitCreate}
      onCancelCreate={cancelCreate}
      onCommitRename={commitRename}
      onCancelRename={cancelRename}
    />
  );

  return (
    <aside className="sidebar" aria-label="File browser" ref={asideRef}>
      {onResizeWidth && (
        <div
          className="sidebar-resize"
          title="Drag to resize"
          onPointerDown={onResizePointerDown}
        />
      )}
      <SidebarHeader
        // A workspace goes by its own name; a plain folder by the folder's.
        name={workspaces?.find((w) => w.root === root)?.name ?? rootName}
        root={root}
        workspaces={workspaces ?? []}
        onOpenWorkspace={onOpenWorkspace}
        onJoinWorkspace={onJoinWorkspace}
        menuOpen={menuOpen}
        setMenuOpen={setMenuOpen}
        onOpenFolder={onOpenFolder}
        onOpenFile={onOpenFilePicker}
        onRevealInFinder={onRevealInFinder ? () => onRevealInFinder(root) : undefined}
        showAll={showAll}
        onToggleShowAll={toggleShowAll}
        onSwitchToSearch={onSwitchToSearch}
        onNewFile={() => void newDocument(createDirFor(primarySelection))}
        onOpenCloud={onOpenCloud}
        onOpenPeople={onOpenPeople}
        onOpenDevices={onOpenDevices}
        onOpenAgents={onOpenAgents}
        onNewLibrary={sectioned ? onNewLibrary : undefined}
        unread={cloud?.notifications.unread ?? 0}
        onOpenNotifications={onOpenNotifications}
        inDrive={inDrive}
      />
      {onMode && (
        <div className="drive-seg sidebar-switch" role="group" aria-label={SWITCH_LABEL} data-testid="sidebar-switch">
          <button type="button" className={inDrive ? "" : "is-on"} aria-pressed={!inDrive} data-testid="switch-documents" onClick={() => onMode("documents")}>
            <DriveIcon name="file" />
            {SWITCH_DOCUMENTS}
          </button>
          <button type="button" className={inDrive ? "is-on" : ""} aria-pressed={inDrive} data-testid="switch-drive" onClick={() => onMode("drive")}>
            <DriveIcon name="drive" />
            {SWITCH_DRIVE}
          </button>
        </div>
      )}
      {inDrive && <DriveSidebar />}
      <div
        ref={bodyRef}
        // The tree stays mounted behind the Drive's places: what is open in
        // it is there again when the switch goes back.
        hidden={inDrive}
        className={`sidebar-body ${!sectioned && dropDir === root ? "is-drop-root" : ""}`}
        onClick={(e) => {
          // Clicking empty space clears the selection (the first list's
          // folder becomes the creation context again).
          if (e.target === e.currentTarget) onSelect([]);
        }}
        onContextMenu={(e) => {
          // A right-click off the rows (theirs stopPropagation) is for the
          // list it is in (`sectionAt`) — a folder that is not connected is
          // one list. Under Shared with me, and in no section, nothing is
          // made, so there is no menu.
          e.preventDefault();
          onSelect([]);
          const list = sectioned ? sectionAt(e.clientY)?.dataset.section : null;
          const team = teamOf(list);
          const target: MenuTarget | null = !sectioned
            ? { path: root, kind: "root" }
            : list === "library"
              ? { path: libraryDir, kind: "section", section: "library" }
              : list === "mine" && hasMine
                ? { path: mineDir, kind: "section", section: "mine" }
                : team
                  ? { path: team.dir, kind: "section", section: team.id }
                  : null;
          setCtxMenu(target && { x: e.clientX, y: e.clientY, target });
        }}
      >
        <div
          className={`tree-section ${sectioned && dropDir === libraryDir ? "is-drop-section" : ""}`}
          data-section="library"
          data-section-dir={libraryDir}
          data-testid={sectioned ? "section-library" : "section-files"}
        >
          {/* A folder tree is one list, and its heading only names it; in
              sections, each heading folds its list away. */}
          <SectionHead
            icon={sectioned ? <LibraryIcon /> : null}
            label={sectioned ? "Library" : "Files"}
            folded={libraryFolded}
            count={layout?.library.length ?? 0}
            onToggle={sectioned ? () => toggleSection("library") : undefined}
            testid={sectioned ? "library" : "files"}
          >
            <button
              className="sidebar-section-btn"
              onClick={() => startNewFolder(createDirIn(libraryDir))}
              title="New folder"
              aria-label="New folder"
            >
              <NewFolderIcon />
            </button>
            <button
              className="sidebar-section-btn"
              onClick={() => void refresh()}
              title="Refresh"
              aria-label="Refresh file list"
            >
              <RefreshIcon />
            </button>
          </SectionHead>
          {error && <div className="sidebar-message sidebar-message-error">{error}</div>}
          {!error && loading && !tree && <div className="sidebar-message">Loading…</div>}
          {!error && layout && !libraryFolded && (
            <>
              {layout.library.length === 0 && !showCreateInLibrary && <div className="sidebar-message">No files yet</div>}
              {(layout.library.length > 0 || showCreateInLibrary) && (
                <ul className="tree" role="tree">
                  {showCreateInLibrary && pendingCreate && createRow}
                  {layout.library.map((child) => renderItem(child, libraryDir, null))}
                </ul>
              )}
            </>
          )}
        </div>
        {!error && layout && sectioned && (
          <>
            {/* Each private library this person is in: a list of its own,
                which only its people have. Notes and folders are made, moved
                and deleted in it as in My files. */}
            {layout.teams.map((team) => {
              const creating = pendingCreate?.parentDir === team.dir;
              return (
                <div
                  key={team.id}
                  className={`tree-section ${dropDir === team.dir ? "is-drop-section" : ""}`}
                  data-section={team.id}
                  data-section-dir={team.dir}
                  data-testid="section-team"
                  data-library={team.name}
                >
                  {pendingRename?.library !== undefined && team.id === `team:${pendingRename.library}` ? (
                    <NameRow
                      depth={0}
                      icon={<LockIcon />}
                      placeholder="Library name"
                      ariaLabel={`Rename ${team.name}`}
                      initialValue={team.name}
                      asListItem={false}
                      onCommit={commitRename}
                      onCancel={cancelRename}
                    />
                  ) : (
                    <SectionHead
                      icon={<LockIcon />}
                      label={team.name}
                      people={team.people}
                      folded={folded.has(team.id)}
                      count={team.children.length}
                      onToggle={() => toggleSection(team.id)}
                      testid="team"
                    >
                      <button
                        className="sidebar-section-btn"
                        data-testid="new-team-folder"
                        onClick={() => startNewFolder(createDirIn(team.dir))}
                        title={`New folder in ${team.name}`}
                        aria-label={`New folder in ${team.name}`}
                      >
                        <NewFolderIcon />
                      </button>
                      <button
                        className="sidebar-section-btn"
                        data-testid="new-team"
                        onClick={() => void newDocument(createDirIn(team.dir))}
                        title={`New note in ${team.name}`}
                        aria-label={`New note in ${team.name}`}
                      >
                        <PlusIcon />
                      </button>
                    </SectionHead>
                  )}
                  {!folded.has(team.id) && (
                    <>
                      {/* The iPhone's words too (`ShareWords.libraryHint`,
                          ios/DoklinKit) — change both. */}
                      {team.children.length === 0 && !creating && (
                        <div className="sidebar-message tree-section-hint">{teamHint(team.name, team.people)}</div>
                      )}
                      {(team.children.length > 0 || creating) && (
                        <ul className="tree" role="tree">
                          {creating && createRow}
                          {team.children.map((child) => renderItem(child, team.dir, null))}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            <div
              className={`tree-section ${hasMine && dropDir === mineDir ? "is-drop-section" : ""}`}
              data-section="mine"
              data-section-dir={hasMine ? mineDir : ""}
              data-testid="section-mine"
            >
              <SectionHead
                icon={<MineIcon />}
                label="My files"
                folded={folded.has("mine")}
                count={layout.mine.length}
                onToggle={() => toggleSection("mine")}
                testid="mine"
              >
                {hasMine && (
                  <>
                    <button
                      className="sidebar-section-btn"
                      data-testid="new-mine-folder"
                      onClick={() => startNewFolder(createDirIn(mineDir))}
                      title="New folder in My files"
                      aria-label="New folder in My files"
                    >
                      <NewFolderIcon />
                    </button>
                    <button
                      className="sidebar-section-btn"
                      data-testid="new-mine"
                      onClick={() => void newDocument(createDirIn(mineDir))}
                      title="New note in My files"
                      aria-label="New note in My files"
                    >
                      <PlusIcon />
                    </button>
                  </>
                )}
              </SectionHead>
              {!folded.has("mine") && (
                <>
                  {/* What an empty list says it is for: the iPhone's words too
                      (`TreeSection.emptyHint`, ios/DoklinKit) — change both. */}
                  {hasMine && layout.mine.length === 0 && !showCreateInMine && (
                    <div className="sidebar-message tree-section-hint">Only you can open what you put here, until you share it.</div>
                  )}
                  {(layout.mine.length > 0 || showCreateInMine) && (
                    <ul className="tree" role="tree">
                      {showCreateInMine && createRow}
                      {/* Before the domain has said this is their My files, nothing here syncs yet. */}
                      {layout.mine.map((child) => renderItem(child, mineDir, hasMine ? null : STRAY_LINE))}
                    </ul>
                  )}
                </>
              )}
            </div>
            {/* What others shared with this person, while there is any: a
                list that holds nothing has no heading. Nothing is made or
                dropped here; what is here and shared by nobody stays on this
                Mac. */}
            {layout.shared.length > 0 && (
              <div className="tree-section" data-section="shared" data-section-dir="" data-testid="section-shared">
                <SectionHead
                  icon={<SharedIcon />}
                  label="Shared with me"
                  folded={folded.has("shared")}
                  count={layout.shared.length}
                  onToggle={() => toggleSection("shared")}
                  testid="shared"
                />
                {!folded.has("shared") && (
                  <ul className="tree" role="tree">
                    {layout.shared.map((child) =>
                      renderItem(child, sharedDir, child.kind === "file" && child.supported === false ? null : shareOf(child) ? null : UNSHARED_LINE),
                    )}
                  </ul>
                )}
              </div>
            )}
            {/* What Finder or an agent put at the workspace's top: in no
                section, so it stays on this Mac. Nothing is dropped here. */}
            {layout.strays.length > 0 && (
              <div className="tree-section" data-section="strays" data-section-dir="" data-testid="section-strays">
                <SectionHead icon={<NowhereIcon />} label="In no section" folded={false} count={0} testid="strays" />
                <ul className="tree" role="tree">
                  {layout.strays.map((child) => renderItem(child, root, STRAY_LINE))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          groups={[ctxItems]}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {dragging && dragging.length > 0 && (
        <div
          ref={ghostRef}
          className={`tree-drag-ghost ${dropDir == null ? "is-invalid" : ""}`}
          style={{
            transform: lastPointRef.current
              ? `translate(${lastPointRef.current.x + 14}px, ${lastPointRef.current.y + 16}px)`
              : undefined,
          }}
          aria-hidden
        >
          {dragging[0].kind === "dir" ? <FolderIcon /> : <FileIcon />}
          <span className="tree-drag-ghost-label">
            {dragging.length > 1
              ? `${dragging.length} items`
              : dragging[0].kind === "file"
                ? stripDocExt(basename(dragging[0].path))
                : basename(dragging[0].path)}
          </span>
          {dropDir != null && (
            <span className="tree-drag-ghost-dest">→ {basename(dropDir)}</span>
          )}
        </div>
      )}
    </aside>
  );
}

function SidebarHeader({
  name,
  root,
  workspaces,
  onOpenWorkspace,
  onJoinWorkspace,
  menuOpen,
  setMenuOpen,
  onOpenFolder,
  onOpenFile,
  onRevealInFinder,
  showAll,
  onToggleShowAll,
  onSwitchToSearch,
  onNewFile,
  onOpenCloud,
  onOpenPeople,
  onOpenDevices,
  onOpenAgents,
  onNewLibrary,
  unread,
  onOpenNotifications,
  inDrive,
}: {
  /** The Drive's places are listed: searching and making documents wait. */
  inDrive: boolean;
  name: string;
  /** The folder this window has open — which of `workspaces` is this one. */
  root: string;
  workspaces: SidebarWorkspace[];
  onOpenWorkspace?: (root: string) => void;
  onJoinWorkspace?: () => void;
  menuOpen: boolean;
  setMenuOpen: (v: boolean) => void;
  onOpenFolder?: () => void;
  onOpenFile?: () => void;
  onRevealInFinder?: () => void;
  // Whether the tree lists every file (non-documents greyed out) or documents
  // only, and the toggle for it.
  showAll: boolean;
  onToggleShowAll: () => void;
  onSwitchToSearch: () => void;
  onNewFile: () => void;
  onOpenCloud?: () => void;
  onOpenPeople?: () => void;
  onOpenDevices?: () => void;
  onOpenAgents?: () => void;
  onNewLibrary?: () => void;
  /** How many notifications are unread, and the way to their list. */
  unread: number;
  onOpenNotifications?: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);

  useDismiss(() => setMenuOpen(false), wrapRef, menuOpen);

  return (
    <div className="sidebar-head">
      {/* The workspace switcher: the folder's initial on a tile, its name,
          and the menu of what else this window can open. */}
      <div ref={wrapRef} className="sidebar-header">
        <button
          className="sidebar-header-button"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title="Workspace menu"
        >
          <span className="ws-tile" aria-hidden>
            {workspaceInitial(name)}
          </span>
          <span className="sidebar-header-name">{name}</span>
          <ChevronDownIcon />
        </button>
        {menuOpen && (
          <div className="sidebar-menu" role="menu">
            {/* The workspaces this Mac belongs to, the open one ticked: what
                makes this a switcher rather than a folder's menu. */}
            {workspaces.length > 0 && (
              <>
                <div className="sidebar-menu-label">Workspaces</div>
                {workspaces.map((w) => (
                  <button
                    key={w.root}
                    role="menuitemradio"
                    aria-checked={w.root === root}
                    className="sidebar-menu-item sidebar-menu-item-check"
                    data-testid="sidebar-menu-workspace"
                    title={`${w.domain} — ${w.root}`}
                    onClick={() => {
                      setMenuOpen(false);
                      if (w.root !== root) onOpenWorkspace?.(w.root);
                    }}
                  >
                    <span className="sidebar-menu-ws">
                      <span className="ws-tile ws-tile--menu" aria-hidden>
                        {workspaceInitial(w.name)}
                      </span>
                      <span className="sidebar-menu-ws-name">{w.name}</span>
                    </span>
                    {w.root === root && <MenuCheckIcon />}
                  </button>
                ))}
              </>
            )}
            {onJoinWorkspace && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                data-testid="sidebar-menu-join"
                onClick={() => {
                  setMenuOpen(false);
                  onJoinWorkspace();
                }}
              >
                Join a workspace…
              </button>
            )}
            {(workspaces.length > 0 || onJoinWorkspace) && <div className="sidebar-menu-sep" role="separator" />}
            {/* Who is in this workspace, their devices, and its agents: the
                workspace's own, so they are here rather than behind the sync
                panel. */}
            {onOpenPeople && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                data-testid="sidebar-menu-people"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenPeople();
                }}
              >
                People…
              </button>
            )}
            {onOpenDevices && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                data-testid="sidebar-menu-devices"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenDevices();
                }}
              >
                Devices…
              </button>
            )}
            {onOpenAgents && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                data-testid="sidebar-menu-agents"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenAgents();
                }}
              >
                Agents…
              </button>
            )}
            {/* A section of its own for a few of them, beside Library. */}
            {onNewLibrary && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                data-testid="sidebar-menu-new-library"
                onClick={() => {
                  setMenuOpen(false);
                  onNewLibrary();
                }}
              >
                New private library…
              </button>
            )}
            {(onOpenPeople || onOpenAgents || onNewLibrary) && <div className="sidebar-menu-sep" role="separator" />}
            {onOpenFolder && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenFolder();
                }}
              >
                Open folder…
              </button>
            )}
            {onOpenFile && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenFile();
                }}
              >
                Open file…
              </button>
            )}
            {onRevealInFinder && (
              <button
                role="menuitem"
                className="sidebar-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onRevealInFinder();
                }}
              >
                Reveal in Finder
              </button>
            )}
            <button
              role="menuitem"
              className="sidebar-menu-item"
              data-testid="sidebar-menu-cloud"
              onClick={() => {
                setMenuOpen(false);
                onOpenCloud?.();
              }}
            >
              Cloud…
            </button>
            <button
              role="menuitemcheckbox"
              aria-checked={showAll}
              className="sidebar-menu-item sidebar-menu-item-check"
              onClick={() => {
                setMenuOpen(false);
                onToggleShowAll();
              }}
            >
              <span>Show all files</span>
              {showAll && <MenuCheckIcon />}
            </button>
          </div>
        )}
        {onOpenNotifications && (
          <button
            className={`sidebar-bell${unread > 0 ? " has-unread" : ""}`}
            data-testid="bell"
            onClick={onOpenNotifications}
            title={unread > 0 ? `Notifications: ${unreadLabel(unread)} unread` : "Notifications"}
            aria-label={unread > 0 ? `Notifications, ${unreadLabel(unread)} unread` : "Notifications"}
          >
            <BellIcon />
            {unread > 0 && (
              <span className="sidebar-bell-count" data-testid="bell-count" aria-hidden>
                {unreadLabel(unread)}
              </span>
            )}
          </button>
        )}
      </div>
      <div className="sidebar-tools" hidden={inDrive}>
        <button
          className="sidebar-search"
          onClick={onSwitchToSearch}
          title={`Search in folder (${keys("⌘⇧F")})`}
          aria-label="Search in folder"
        >
          <SearchIcon />
          <span className="sidebar-search-label">Search</span>
          <kbd>{keys("⌘⇧F")}</kbd>
        </button>
        <button
          className="sidebar-new"
          onClick={onNewFile}
          title="New document"
          aria-label="New document"
        >
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}

// A list's heading: its icon and name — which fold the list away, where it
// can be folded — how many rows it holds while folded, and the list's own
// actions. It pins to the top of the tree while the list's rows scroll under
// it, so the list in view is always named.
function SectionHead({
  icon,
  label,
  people,
  folded,
  count,
  onToggle,
  testid,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  // For a private library: how many people are in it.
  people?: number;
  folded: boolean;
  // The rows at the top of the list, shown while it is folded.
  count: number;
  onToggle?: () => void;
  testid: string;
  children?: React.ReactNode;
}) {
  const name = (
    <>
      {icon}
      <span className="sidebar-section-label">{label}</span>
      {people !== undefined && (
        <span className="tree-section-people" data-testid={`section-${testid}-people`} title={peopleLine(people)}>
          <PeopleIcon />
          {people}
        </span>
      )}
    </>
  );
  return (
    <div className="sidebar-section tree-section-head">
      {onToggle ? (
        <button
          className={`tree-section-toggle ${folded ? "is-folded" : ""}`}
          onClick={onToggle}
          aria-expanded={!folded}
          title={folded ? `Show ${label}` : `Hide ${label}`}
          data-testid={`section-${testid}-toggle`}
        >
          {name}
          <span className="tree-section-chevron">
            <ChevronRightIcon />
          </span>
          {folded && count > 0 && (
            <span className="tree-section-count" data-testid={`section-${testid}-count`}>
              {count}
            </span>
          )}
        </button>
      ) : (
        <span className="tree-section-toggle">{name}</span>
      )}
      <span className="sidebar-section-actions">{children}</span>
    </div>
  );
}

function TreeItem({
  node,
  depth,
  parentDir,
  currentPath,
  currentTitle,
  selection,
  cutPaths,
  openDirs,
  pendingCreate,
  pendingRename,
  dragPaths,
  dropDir,
  dnd,
  presence,
  published,
  shares,
  shareMarks,
  loose = null,
  synced,
  onToggle,
  onOpenFile,
  onOpenBoard,
  onRowClick,
  onRowMenu,
  onCommitCreate,
  onCancelCreate,
  onCommitRename,
  onCancelRename,
}: {
  node: TreeNode;
  depth: number;
  parentDir: string;
  currentPath: string | null;
  currentTitle?: string;
  selection: SidebarSelection[];
  // Roots of a pending Cut (dimmed until pasted or replaced).
  cutPaths: Set<string>;
  // The folders showing their contents.
  openDirs: Set<string>;
  pendingCreate: PendingCreate | null;
  pendingRename: PendingRename | null;
  // The dragged rows' paths (dimmed) and the highlighted destination folder.
  // dropDir is null when the target is a list's own folder — its section (or,
  // for a folder that is not connected, the tree container) carries that
  // highlight instead of any row.
  dragPaths: Set<string>;
  dropDir: string | null;
  dnd: TreeDnd;
  // Names of the people editing a file right now, by absolute path.
  presence: Map<string, string[]>;
  // Rows with a public page of their own, by absolute path.
  published: Map<string, PublicPage>;
  // What is shared, by its row (`shareKey`): such a row says so, and one
  // shared with this person is not dragged away.
  shares: Map<string, CloudSpace>;
  // The mark each such row shows, by the same key: none for a share inside
  // a private library that nobody outside it is on.
  shareMarks: Map<string, ShareMark>;
  // Why the row at this level is in no section, so syncs nowhere; null when
  // it is in one.
  loose?: string | null;
  // The workspace is connected: what it holds besides markdown and html stays
  // on this Mac, and its row says so.
  synced: boolean;
  onToggle: (path: string) => void;
  onOpenFile: (path: string) => void;
  onOpenBoard?: (dir: string) => void;
  // Modifier-aware selection; true = a multi-select gesture the row must not
  // also act on (no open/toggle).
  onRowClick: (e: React.MouseEvent, entry: SidebarSelection) => boolean;
  onRowMenu: (
    e: React.MouseEvent,
    target: { path: string; kind: "file" | "dir"; openable?: boolean },
  ) => void;
  onCommitCreate: (name: string) => Promise<string | null>;
  onCancelCreate: () => void;
  onCommitRename: (name: string) => Promise<string | null>;
  onCancelRename: () => void;
}) {
  const isSelected = selection.some((s) => s.path === node.path);
  const isCut = cutPaths.has(node.path);
  const isDragSource = dragPaths.has(node.path);
  // Rows inside the destination folder get a soft wash, so the whole drop
  // container reads as one region (the folder row itself gets the strong ring).
  const inDropDir = dropDir != null && node.path.startsWith(dropDir + "/");
  const renamingHere = pendingRename?.path === node.path;

  if (node.kind === "file") {
    // A file the app can't open (only ever listed in "Show all files"): the
    // row exists so its presence is visible, greyed out. A click opens it
    // like any file — its tab says it isn't a document — and everything
    // filesystem-level (select, move, rename, delete) works as usual.
    const openable = isOpenable(node);
    if (renamingHere) {
      return (
        <NameRow
          depth={depth}
          icon={<FileIcon />}
          placeholder="File name"
          ariaLabel={`Rename ${node.name}`}
          initialValue={openable ? stripDocExt(node.name) : node.name}
          onCommit={onCommitRename}
          onCancel={onCancelRename}
        />
      );
    }
    const active = node.path === currentPath;
    const editors = presence.get(node.path);
    const page = published.get(node.path);
    const share = openable ? (shares.get(shareKey(node.path, "file")) ?? null) : null;
    const shareMark = openable ? shareMarks.get(shareKey(node.path, "file")) : undefined;
    return (
      <li role="treeitem" aria-selected={active || isSelected}>
        <button
          className={`tree-row tree-file ${active ? "is-active" : ""} ${isSelected ? "is-selected" : ""} ${isCut ? "is-cut" : ""} ${isDragSource ? "is-drag-source" : ""} ${inDropDir ? "is-drop-within" : ""} ${openable ? "" : "is-unsupported"} ${loose ? "is-nowhere" : ""}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          data-tree-path={node.path}
          data-tree-kind="file"
          data-tree-parent={parentDir}
          onClick={(e) => {
            if (dnd.suppressClick()) return;
            if (onRowClick(e, { path: node.path, kind: "file" })) return;
            onOpenFile(node.path);
          }}
          // What is shared with this person stays where its owner keeps it.
          onPointerDown={
            share?.placed === false ? undefined : (e) => dnd.onPointerDown(e, { path: node.path, kind: "file", openable })
          }
          onPointerMove={dnd.onPointerMove}
          onPointerUp={dnd.onPointerUp}
          onPointerCancel={dnd.onPointerCancel}
          onContextMenu={(e) => onRowMenu(e, { path: node.path, kind: "file", openable })}
          title={
            openable
              ? node.path
              : synced
                ? "Stays on this Mac — Doklin syncs markdown and html"
                : `${node.path} — Doklin can’t open this file type`
          }
        >
          {openable ? <DocTypeIcon node={node} /> : <FileIcon />}
          <span className="tree-label">
            {active && currentTitle ? currentTitle : openable ? stripDocExt(node.name) : node.name}
          </span>
          {loose && <NowhereMark line={loose} />}
          {shareMark && <SharedMark mark={shareMark} />}
          {page && <span className="tree-published" title={`Published at /${page.slug}`} data-testid="tree-published" />}
          {editors && (
            <Facepile
              names={editors}
              size={16}
              max={2}
              title={`${[...new Set(editors)].join(", ")} — editing now`}
              testid="tree-presence"
            />
          )}
        </button>
      </li>
    );
  }

  const share = shares.get(shareKey(node.path, "dir")) ?? null;
  const shareMark = shareMarks.get(shareKey(node.path, "dir"));
  // A board's folder never opens: what is in it is on its board.
  const isOpen = !node.board && openDirs.has(node.path);
  const active = node.board && node.path === currentPath;
  const creatingHere = pendingCreate?.parentDir === node.path;
  const isDropTarget = dropDir === node.path;
  return (
    <li role="treeitem" aria-expanded={node.board ? undefined : isOpen} aria-selected={active || isSelected}>
      {renamingHere ? (
        <NameRow
          depth={depth}
          icon={<FolderIcon />}
          placeholder="Folder name"
          ariaLabel={`Rename ${node.name}`}
          initialValue={node.name}
          asListItem={false}
          onCommit={onCommitRename}
          onCancel={onCancelRename}
        />
      ) : (
        <button
          className={`tree-row tree-dir ${active ? "is-active" : ""} ${isSelected ? "is-selected" : ""} ${isCut ? "is-cut" : ""} ${isDragSource ? "is-drag-source" : ""} ${isDropTarget ? "is-drop-target" : ""} ${inDropDir ? "is-drop-within" : ""} ${loose ? "is-nowhere" : ""}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          data-tree-path={node.path}
          data-tree-kind="dir"
          data-tree-parent={parentDir}
          onClick={(e) => {
            if (dnd.suppressClick()) return;
            if (onRowClick(e, { path: node.path, kind: "dir" })) return;
            if (!node.board) onToggle(node.path);
            else onOpenBoard?.(node.path);
          }}
          // What is shared with this person stays where its owner keeps it.
          onPointerDown={
            share?.placed === false ? undefined : (e) => dnd.onPointerDown(e, { path: node.path, kind: "dir" })
          }
          onPointerMove={dnd.onPointerMove}
          onPointerUp={dnd.onPointerUp}
          onPointerCancel={dnd.onPointerCancel}
          onContextMenu={(e) => onRowMenu(e, { path: node.path, kind: "dir" })}
          title={node.path}
        >
          {node.board ? (
            <span className="tree-board" title="Shown as a board" data-testid="tree-board">
              <BoardIcon />
            </span>
          ) : (
            <span className={`tree-chevron ${isOpen ? "" : "is-collapsed"}`}>
              <ChevronRightIcon />
            </span>
          )}
          <span className="tree-label tree-dir-label">{node.name}</span>
          {loose && <NowhereMark line={loose} />}
          {shareMark && <SharedMark mark={shareMark} />}
        </button>
      )}
      {isOpen && (
        // --depth places the folder's indent guide under its chevron.
        <ul role="group" style={{ "--depth": depth } as React.CSSProperties}>
          {creatingHere && pendingCreate && (
            <NameRow
              depth={depth + 1}
              icon={<NewFolderIcon />}
              placeholder="Folder name"
              ariaLabel="New folder"
              onCommit={onCommitCreate}
              onCancel={onCancelCreate}
            />
          )}
          {node.children.map((c) => (
            <TreeItem
              key={c.path}
              node={c}
              depth={depth + 1}
              parentDir={node.path}
              currentPath={currentPath}
              currentTitle={currentTitle}
              selection={selection}
              cutPaths={cutPaths}
              openDirs={openDirs}
              pendingCreate={pendingCreate}
              pendingRename={pendingRename}
              dragPaths={dragPaths}
              dropDir={dropDir}
              dnd={dnd}
              presence={presence}
              published={published}
              shares={shares}
              shareMarks={shareMarks}
              synced={synced}
              onToggle={onToggle}
              onOpenFile={onOpenFile}
              onOpenBoard={onOpenBoard}
              onRowClick={onRowClick}
              onRowMenu={onRowMenu}
              onCommitCreate={onCommitCreate}
              onCancelCreate={onCancelCreate}
              onCommitRename={onCommitRename}
              onCancelRename={onCancelRename}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

// The mark on the row of something shared (`sharedMark`, src/cloud.ts).
type ShareMark = { line: string; count: number | null };
function SharedMark({ mark }: { mark: ShareMark }) {
  return (
    <span className="tree-shared" data-testid="tree-shared" title={mark.line} aria-label={mark.line}>
      <SharedIcon />
      {mark.count}
    </span>
  );
}

// A row's "not synced" mark, with why on hover.
function NowhereMark({ line }: { line: string }) {
  return (
    <span className="tree-nowhere" data-testid="tree-nowhere" title={line}>
      not synced
    </span>
  );
}

// The inline name input for New Folder / Rename, rendered in place
// in the tree (VS Code-style). Enter commits — a validation or backend error
// keeps the row open with the message under it; Esc cancels; clicking away
// commits a valid name and otherwise abandons the row. A pre-filled value
// (rename) starts fully selected so typing replaces it wholesale.
function NameRow({
  depth,
  icon,
  placeholder,
  ariaLabel,
  initialValue = "",
  asListItem = true,
  onCommit,
  onCancel,
}: {
  depth: number;
  icon: React.ReactNode;
  placeholder: string;
  ariaLabel: string;
  initialValue?: string;
  // false when the row replaces a folder row INSIDE that folder's <li> (its
  // children stay rendered below) — an <li> may only sit directly in a list.
  asListItem?: boolean;
  onCommit: (name: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Guards double-submit: Enter triggers commit AND blurs focus-follow-ups.
  const doneRef = useRef(false);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const submit = useCallback(
    async (viaBlur: boolean) => {
      if (doneRef.current) return;
      if (!value.trim()) {
        if (viaBlur) {
          doneRef.current = true;
          onCancel();
        }
        return;
      }
      doneRef.current = true;
      const err = await onCommit(value);
      if (err) {
        doneRef.current = false;
        if (viaBlur) {
          onCancel(); // click-away abandons an invalid name instead of fighting focus
        } else {
          setError(err);
          inputRef.current?.focus();
        }
      }
    },
    [value, onCommit, onCancel],
  );

  const Wrapper = asListItem ? "li" : "div";
  return (
    <Wrapper role={asListItem ? "treeitem" : undefined} className="tree-create">
      <div className="tree-create-row" style={{ paddingLeft: 8 + depth * 14 }}>
        {icon}
        <input
          ref={inputRef}
          className="tree-create-input"
          type="text"
          value={value}
          placeholder={placeholder}
          autoFocus
          spellCheck={false}
          aria-label={ariaLabel}
          aria-invalid={error != null}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit(false);
            } else if (e.key === "Escape") {
              e.preventDefault();
              doneRef.current = true;
              onCancel();
            }
            e.stopPropagation(); // keep app-level shortcuts (⌘N, ⌘⌫…) out of the input
          }}
          onBlur={() => void submit(true)}
        />
      </div>
      {error && (
        <div className="tree-create-error" style={{ marginLeft: 8 + depth * 14 }} role="alert">
          {error}
        </div>
      )}
    </Wrapper>
  );
}

function stripDocExt(name: string): string {
  return name.replace(DOC_EXT_RE, "");
}

/* ---------- Icons ---------- */

// The workspace tile's letter: the folder name's first letter or digit,
// skipping a leading dot or underscore.
function workspaceInitial(name: string): string {
  const m = name.match(/[\p{L}\p{N}]/u);
  return m ? m[0].toUpperCase() : "·";
}

function BellIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="9 6 15 12 9 18" />
    </svg>
  );
}

// The tick on a checked workspace-menu item ("Show all files").
function MenuCheckIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      width="15"
      height="15"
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

// The row glyph for a file, chosen by document type. Shape-only — all three
// keep the same muted stroke as FolderIcon, so the type reads without any
// color. A standalone .html gets the code-page mark; a markdown row with a
// folded html rendition gets the stacked "pair" mark; plain markdown gets the
// text-page mark.
function DocTypeIcon({ node }: { node: Extract<TreeNode, { kind: "file" }> }) {
  if (HTML_EXT_RE.test(node.name)) return <HtmlDocIcon />;
  if (node.paired) return <BundledDocIcon />;
  return <MarkdownDocIcon />;
}

function MarkdownDocIcon() {
  return (
    <svg
      width="15"
      height="15"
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
      <line x1="9" y1="13" x2="15" y2="13" />
      <line x1="9" y1="17" x2="13" y2="17" />
    </svg>
  );
}

function HtmlDocIcon() {
  return (
    <svg
      width="15"
      height="15"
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
      <polyline points="10 12 8 15 10 18" />
      <polyline points="14 12 16 15 14 18" />
    </svg>
  );
}

function BundledDocIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M15 2H9a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V6z" />
      <polyline points="15 2 15 6 19 6" />
      <path d="M4 7v12a2 2 0 0 0 2 2h9" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg
      width="15"
      height="15"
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

// Who a private library is for, in words: its heading's count says so, and
// its empty list. The iPhone's words too (`ShareWords.libraryPeople` and
// `ShareWords.libraryHint`, ios/DoklinKit) — change both.
const peopleLine = (people: number): string =>
  people <= 1 ? "A private library. Only you are in it." : `A private library. ${people} people are in it.`;
const teamHint = (name: string, people: number): string =>
  people <= 1
    ? `Only you can open what you put in “${name}”, until you add people to it.`
    : `Only the ${people} people in “${name}” can open what is put here.`;

// The lists' icons: Library (books on a shelf), a private library (a lock),
// the people you choose, you, and what is in no section.
function LockIcon() {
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
      data-testid="section-lock"
    >
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

// The mark before a private library's count of people.
function PeopleIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <circle cx="17.5" cy="9" r="2.5" />
      <path d="M17.5 14.5a4.5 4.5 0 0 1 4 5" />
    </svg>
  );
}

function LibraryIcon() {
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
      <path d="M4 4v16" />
      <path d="M8 7v13" />
      <path d="M12 5v15" />
      <path d="m16 6 4 14" />
    </svg>
  );
}

function SharedIcon() {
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
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <circle cx="17.5" cy="9" r="2.5" />
      <path d="M17.5 14.5a4.5 4.5 0 0 1 4 5" />
    </svg>
  );
}

function MineIcon() {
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
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  );
}

function NowhereIcon() {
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
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 0 1 2.5 8.24" />
      <line x1="3" y1="3" x2="21" y2="21" />
    </svg>
  );
}

function NewFolderIcon() {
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
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <line x1="12" y1="10" x2="12" y2="16" />
      <line x1="9" y1="13" x2="15" y2="13" />
    </svg>
  );
}

function SearchIcon() {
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
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </svg>
  );
}
