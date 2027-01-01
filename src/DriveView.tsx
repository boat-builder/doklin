// The Drive, in place of the documents while the sidebar's switch is on
// Drive (docs/drive.md, *What the apps show*): a folder as a grid or a
// list, the panel of the file selected, uploads with their questions,
// Shared with me and Recently deleted. Its places are in the sidebar
// (DriveSidebar.tsx); what the two share is in driveStore.ts.
//
// A listing is read when its folder is shown, on Refresh, and after a
// change made here (rule 9). A refusal is told by its code, and said in the
// worker's sentence or, for the few the contract words, in the app's own
// (driveWords.ts).
//
// With *Links*: Copy link, the questions before a replace or a delete of a
// file documents use, a rename's rounds over the links that showed the old
// name, a link's file opened in the viewer (`driveStore.openLink`), and a
// file dragged out of the folder onto a tab and into its note, which writes
// the file's link there (driveLinkChip.ts).
//
// With *Tags, descriptions and search*: the filter bar under the header
// (DriveFilterBar.tsx). While it asks for something the folder shows what
// was found, in it and beneath it, flat, each file with its place; a found
// file is opened, tagged and deleted from there, and moved or shared from
// its own folder (*Show in its folder*). A file the workspace's search
// found opens in the viewer, whose Back says Search (`driveStore.openFound`).
//
// Files dragged in from another app are followed by the backend's `onDrag`
// (a Mac's window gets no DOM drag events), and a move inside the Drive by
// the pointer: both find what is under them by the `data-drive-*`
// attributes the tiles, the trail and the sidebar's rows carry.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { backend } from "./backend";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import {
  DriveRefused,
  refusalCode,
  type DriveAim,
  type DriveAnswer,
  type DriveCurrent,
  type DriveFile,
  type DriveFileInfo,
  type DriveListing,
  type DriveShare,
  type DriveSource,
  type DriveUploadJob,
  type DriveUse,
  type LinksAnswer,
} from "./drive";
import DriveDeleted from "./DriveDeleted";
import DriveDetails from "./DriveDetails";
import DriveFilterBar, { useDriveFilter } from "./DriveFilterBar";
import DriveFolderView, { itemId, type DriveItem } from "./DriveFolderView";
import { DriveIcon } from "./DriveIcons";
import { useDriveNames } from "./drivePeople";
import { driveLinks } from "./driveLinks";
import { dropFileLink, noteUnder } from "./driveLinkChip";
import {
  DeletedQuestion,
  DriveQuestion,
  ExistsQuestion,
  LinkDeletedQuestion,
  NameDialog,
  SeveralQuestion,
  UnseenQuestion,
  UsedDeleteQuestion,
  UsedReplaceQuestion,
} from "./DriveQuestions";
import { intoAttr } from "./DriveSidebar";
import {
  DriveHostContext,
  driveFilePath,
  drivePath,
  driveStore,
  folderTrail,
  othersIn,
  placeOf,
  sectionOf,
  spaceName,
  trailTo,
  useDriveStore,
  wayInto,
  type DriveHeld,
  type DriveHost,
  type DriveSpot,
  type NewFileTag,
} from "./driveStore";
import DriveUploads, { ASKED_CODES, useDriveUploads } from "./DriveUploads";
import DriveViewer from "./DriveViewer";
import { DriveShareDialog, type DriveShareTarget } from "./ShareDialog";
import {
  CANCEL,
  CLEAR_FILTERS,
  COPY_LINK,
  COPY_PATH,
  CREATE,
  DELETE,
  DETAILS_LABEL,
  DISMISS,
  DOWNLOAD,
  DRIVE_LOADING,
  EMPTY_LINE,
  EMPTY_TITLE,
  FOLDERS_NOT_TAKEN,
  FULL_TITLE,
  LINK_CANT_OPEN_BODY,
  LINK_CANT_OPEN_TITLE,
  LOADING_MORE,
  LOOK_WHOLE_DRIVE,
  MOVE_TO,
  NEEDS_WORKER,
  NEW_FOLDER,
  NEW_FOLDER_NAME,
  NEW_FOLDER_TITLE,
  NO_MATCH,
  OK,
  ONE_FILE_A_VERSION,
  OPEN,
  GONE,
  PLACE_GONE,
  RECENTLY_DELETED,
  REFRESH,
  RENAME,
  SEARCH_BACK,
  SHARE,
  SHARED_BODY,
  SHARED_HEAD,
  SHARED_WITH_ME,
  SHOW_DELETED,
  SHOW_IN_FOLDER,
  SHOW_VERSIONS,
  TODAY_EVERYONE,
  TODAY_ONLY_YOU,
  UNDO,
  UPLOAD,
  VIEW_GRID,
  VIEW_LABEL,
  VIEW_LIST,
  dropToFolder,
  dropToEmbed,
  dropToLink,
  itemsWords,
  linkNoVersion,
  moveButton,
  moveTitle,
  moveToEveryone,
  moveToOnlyYou,
  moveToPeople,
  noMatchLine,
  noteDeleted,
  noteDeletedSeveral,
  noteKeptBoth,
  noteRestored,
  noteSameVersion,
  noteShared,
  noteUpdated,
  renameTitle,
  selectedWords,
  sharedTitle,
  todayPeople,
  tooLargeTitle,
} from "./driveWords";
import { keys } from "./keys";
import type { TagDef } from "./tags";
import "./styles/drive.css";

export type DriveProps = {
  root: string;
  /** The domain's id for this person; null until it has said. */
  meId: string | null;
  /** The workspace's name. */
  workspace: string;
  /** Open a document that links to a file (*Used in*). */
  onOpenDocument?: (use: DriveUse, newTab: boolean) => void;
  /** Where that document is in the workspace, as the window knows it now. */
  documentPath?: (use: DriveUse) => string;
  /** Show the documents in the Drive's place. */
  onShowDocuments?: () => void;
  /** The workspace's tags, which a file takes as a note does. */
  tagList?: TagDef[];
  /** A file's *New tag…* and a chip's *Edit…*: the documents' dialogs. */
  onNewTag?: (ask: NewFileTag) => void;
  onEditTag?: (name: string) => void;
  /** The viewer opened from the workspace's search was closed. */
  onBackToSearch?: () => void;
};

const NO_TAGS: TagDef[] = [];

/** Grid or list, kept per device. */
const VIEW_KEY = "doklin:drive-view";
const readView = (): "grid" | "list" => {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
};

/** How far the pointer travels before a press is a drag. */
const DRAG_THRESHOLD_PX = 5;
/** How long typed letters are one word to jump to. */
const TYPE_AHEAD_MS = 800;

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const spotKey = (spot: DriveSpot): string =>
  spot.at === "folder" ? `f|${spot.space}|${spot.folder}` : spot.at === "shared" ? "shared" : `d|${spot.inside?.space ?? ""}|${spot.inside?.folder.id ?? ""}`;

/** Where a file is shown: its folder, or for a shared file where its share sits. */
function spotOfFile(held: DriveHeld, file: DriveFile): DriveSpot {
  if (held.shares[file.space]?.kind === "file") {
    const seat = held.seats[file.space];
    return !seat || seat === "shared" ? { at: "shared" } : { at: "folder", space: seat.space, folder: seat.folder };
  }
  return { at: "folder", space: file.space, folder: file.folder };
}

/** A name taken in the folder shown, asked about before its upload starts. */
type Clash = { source: DriveSource; existing: DriveFile; space: string; folder: string };

/** A refusal said in a dialog of the app's own. */
type Refusal = { title: string; body: string; deleted?: boolean };

/** A move to another section, waiting for its answer. */
type MoveAsk = { items: DriveItem[]; from: string; to: { space: string; folder: string } };

/** `linked`: opened from a link, with the file alone until its folder's
 *  listing is here; `key` tells one such open from the next; `comments`:
 *  opened from a mention, with the file's Comments showing. */
type Viewing = {
  files: DriveFile[];
  index: number;
  version?: number;
  linked?: boolean;
  key?: number;
  comments?: boolean;
  /** Opened from a person tag's notification: with its Details showing. */
  details?: boolean;
  /** Opened from the workspace's search: Back says Search, and returns there. */
  from?: "search";
  /** A PDF's page to open at: its block in a note was turned to it. */
  page?: number;
};

/** A replace of a file documents use, waiting for its answer. */
type ReplaceAsk = { file: DriveFile; uses: number; more: boolean; run: () => void; job?: string };

/** A delete of files documents use, waiting for its answer. */
type DeleteAsk = { items: DriveItem[]; used: { name: string; uses: number; more: boolean }[] };

/** How many files' links are asked about at once before a delete. */
const USES_AT_ONCE = 6;
/** How long a file dragged out of the folder rests on a tab before the tab
 *  comes to the front. */
const SPRING_MS = 550;

export default function Drive({
  root,
  meId,
  workspace,
  onOpenDocument,
  documentPath,
  onShowDocuments,
  tagList = NO_TAGS,
  onNewTag,
  onEditTag,
  onBackToSearch,
}: DriveProps) {
  const drive = backend.drive;
  const held = useDriveStore();
  const names = useDriveNames(root, meId);
  const spot = held.spot;
  const at = spotKey(spot);
  const ready = held.root === root && held.status === "ready";

  const [view, setView] = useState<"grid" | "list">(readView);
  const [listing, setListing] = useState<(DriveListing & { key: string }) | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; groups: ContextMenuItem[][] } | null>(null);
  const [naming, setNaming] = useState<{ kind: "new" } | { kind: "rename"; item: DriveItem } | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [moveAsk, setMoveAsk] = useState<MoveAsk | null>(null);
  // Before a replace or a delete of a file documents use (*Links*).
  const [replaceAsks, setReplaceAsks] = useState<ReplaceAsk[]>([]);
  const [deleteAsk, setDeleteAsk] = useState<DeleteAsk | null>(null);
  // A link's file that is in Recently deleted, and the version it pins.
  const [linkDeleted, setLinkDeleted] = useState<{ file: DriveFile; version: number | null } | null>(null);
  const [shareFor, setShareFor] = useState<DriveShareTarget | null>(null);
  // Names taken, asked about before their uploads start: several at once,
  // then one at a time.
  const [several, setSeveral] = useState<{ clashes: Clash[]; all: number } | null>(null);
  const [clashes, setClashes] = useState<Clash[]>([]);
  // The questions put aside (Show Recently deleted), by job id.
  const [snoozed, setSnoozed] = useState<Set<string>>(() => new Set());
  // Files from another app over the window: over the folder, or over a file.
  const [dropOver, setDropOver] = useState<{ file: string | null } | null>(null);
  // What a move inside the Drive carries, by key.
  const [moving, setMoving] = useState<Set<string> | null>(null);

  // What the window around the Drive does for it, as its panels ask.
  const hostProps = useRef({ onOpenDocument, documentPath, onShowDocuments, onNewTag, onEditTag, onBackToSearch });
  hostProps.current = { onOpenDocument, documentPath, onShowDocuments, onNewTag, onEditTag, onBackToSearch };
  const canTag = onNewTag !== undefined;
  const host = useMemo<DriveHost>(
    () => ({
      openDocument: (use, newTab) => hostProps.current.onOpenDocument?.(use, newTab),
      documentPath: (use) => hostProps.current.documentPath?.(use) ?? use.path,
      showDocuments: () => hostProps.current.onShowDocuments?.(),
      tags: tagList,
      newTag: canTag ? (ask) => hostProps.current.onNewTag?.(ask) : undefined,
      editTag: (name) => hostProps.current.onEditTag?.(name),
      backToSearch: () => hostProps.current.onBackToSearch?.(),
    }),
    [tagList, canTag],
  );

  // The filter under the header, and what it finds in the folder shown.
  const hereSpace = spot.at === "folder" ? spot.space : null;
  const hereFolder = spot.at === "folder" ? spot.folder : "";
  const here = useMemo(() => (hereSpace === null ? null : { space: hereSpace, folder: hereFolder }), [hereSpace, hereFolder]);
  const filtered = useDriveFilter(root, here, tagList);
  const flat = filtered.active;

  const uploads = useDriveUploads(root);
  const body = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  // What each upload started here was aimed at as the folder showed it: a
  // note says where the file is when that changed meanwhile.
  const shownAs = useRef(new Map<string, { folder: string; name: string }>());
  const dragEnded = useRef(0);
  const typed = useRef({ text: "", at: 0 });

  /* ---------- Reading ---------- */

  useEffect(() => {
    void driveStore.open(root, workspace);
  }, [root, workspace]);

  const reading = useRef(0);
  const readListing = useCallback(async () => {
    if (!drive || !ready || spot.at !== "folder") return;
    const turn = ++reading.current;
    try {
      const page = await drive.list(root, spot.space, spot.folder);
      if (turn !== reading.current) return;
      driveStore.sawShares(spot.space, page);
      setListing({ ...page, key: at });
      setListError(null);
    } catch (e) {
      if (turn !== reading.current) return;
      // The place this tab was in is gone (unshared, deleted, another
      // workspace): Library, saying why. Library itself is never gone.
      if (refusalCode(e) === "gone" && (spot.space !== "" || spot.folder !== "")) {
        driveStore.go({ at: "folder", space: "", folder: "" });
        driveStore.note(PLACE_GONE);
        return;
      }
      setListError(errText(e));
    }
    // `at` names the spot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drive, root, ready, at]);

  // The folder shown changed, or something changed it from elsewhere.
  useEffect(() => {
    setListError(null);
    void readListing();
  }, [readListing, held.epoch]);

  // Another folder: nothing of the last one stays selected.
  useEffect(() => {
    setSelected(new Set());
    setCursor(null);
    anchor.current = null;
    body.current?.scrollTo({ top: 0 });
  }, [at]);

  const shown = listing && listing.key === at ? listing : null;

  const readMore = useCallback(async () => {
    if (!drive || !shown || shown.next === undefined || loadingMore || spot.at !== "folder") return;
    setLoadingMore(true);
    const turn = reading.current;
    try {
      const page = await drive.list(root, spot.space, spot.folder, shown.next);
      if (turn !== reading.current) return;
      setListing((prev) => (prev && prev.key === at ? { ...prev, files: [...prev.files, ...page.files], next: page.next } : prev));
    } catch (e) {
      driveStore.fail(e);
    } finally {
      setLoadingMore(false);
    }
  }, [drive, root, shown, loadingMore, spot, at]);

  // The page after, once the end of this one scrolls into view.
  useEffect(() => {
    const el = more.current;
    if (!el || !shown || shown.next === undefined || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void readMore(), { root: body.current });
    seen.observe(el);
    return () => seen.disconnect();
  }, [shown, readMore]);

  /** Read again what a change here touched: the folder shown, the section's
   *  folders, and what is deleted. */
  const askAgain = filtered.again;
  const reread = useCallback(
    (also: { folders?: string; deleted?: boolean } = {}) => {
      void readListing();
      // What a filter found is asked again too.
      askAgain();
      if (also.folders !== undefined) void driveStore.refreshFolders(also.folders);
      if (also.deleted) void driveStore.refreshDeleted();
    },
    [readListing, askAgain],
  );

  /* ---------- What is shown ---------- */

  const items = useMemo<DriveItem[]>(() => {
    if (spot.at === "shared") {
      return (held.places?.shared ?? []).flatMap((share): DriveItem[] =>
        share.kind === "folder"
          ? [{ key: `s:${share.id}`, type: "share", name: share.name, share }]
          : share.file
            ? [{ key: `f:${share.file.id}`, type: "file", name: share.file.name, file: share.file, share }]
            : [],
      );
    }
    // A filter's files, flat, each with where it is.
    if (spot.at === "folder" && flat) {
      return (filtered.found ?? []).map((file): DriveItem => ({
        key: `f:${file.id}`,
        type: "file",
        name: file.name,
        file,
        found: {
          trail: file.trail,
          place: trailTo(held, file.space, file.trail, SHARED_WITH_ME)
            .map((step) => step.name)
            .join(" / "),
        },
      }));
    }
    if (spot.at !== "folder" || !shown) return [];
    const folders: DriveItem[] = [
      ...shown.folders.map((folder): DriveItem => ({ key: `d:${folder.id}`, type: "folder", name: folder.name, space: spot.space, folder })),
      ...shown.shares.filter((s) => s.kind === "folder").map((share): DriveItem => ({ key: `s:${share.id}`, type: "share", name: share.name, share })),
    ].sort(byName);
    const sharedFiles = shown.shares.flatMap((share): DriveItem[] =>
      share.kind === "file" && share.file ? [{ key: `f:${share.file.id}`, type: "file", name: share.file.name, file: share.file, share }] : [],
    );
    const files: DriveItem[] = shown.files.map((file): DriveItem => ({ key: `f:${file.id}`, type: "file", name: file.name, file }));
    // The files come in the worker's order, a page at a time; a shared file
    // is put among them by its name.
    return [...folders, ...(sharedFiles.length > 0 ? [...files, ...sharedFiles].sort(byName) : files)];
    // `held` names the places a found file is in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot, shown, held.places, held.folders, held.shares, held.seats, flat, filtered.found]);

  // A filter begun or cleared: what was selected in the other list is not.
  useEffect(() => {
    setSelected(new Set());
    setCursor(null);
    anchor.current = null;
  }, [flat]);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const byKey = useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);
  const chosen = useMemo(() => items.filter((item) => selected.has(item.key)), [items, selected]);
  const panelItem = chosen.length === 1 && chosen[0].type === "file" ? chosen[0] : null;

  // A file to select once its folder is shown (Show versions, Undo).
  useEffect(() => {
    if (held.select === null) return;
    const key = `f:${held.select}`;
    if (!byKey.has(key)) return;
    setSelected(new Set([key]));
    setCursor(key);
    anchor.current = key;
    driveStore.selected();
    requestAnimationFrame(() => document.getElementById(itemId(key))?.scrollIntoView({ block: "nearest" }));
  }, [held.select, byKey]);

  // The uploads into the folder shown: new versions by their file, and new
  // files as tiles of their own.
  const { uploading, arriving } = useMemo(() => {
    const versions: Record<string, DriveUploadJob> = {};
    const fresh: DriveUploadJob[] = [];
    if (spot.at === "folder") {
      for (const job of uploads.jobs) {
        if (job.state === "failed" || job.state === "asking") continue;
        if (job.file) versions[job.file] = job;
        else if (job.space === spot.space && (job.folder ?? "") === spot.folder) fresh.push(job);
      }
    }
    return { uploading: versions, arriving: fresh };
  }, [uploads.jobs, spot]);

  const section = spot.at === "folder" ? sectionOf(held, spot.space) : null;
  const hereShare = spot.at === "folder" && !section ? (held.shares[spot.space] ?? null) : null;
  const hereName =
    spot.at === "folder"
      ? spot.folder === ""
        ? spaceName(held, spot.space)
        : (shown?.folder.name ?? folderTrail(held, spot.space, spot.folder).slice(-1)[0]?.name ?? "")
      : spot.at === "shared"
        ? SHARED_WITH_ME
        : (spot.inside?.folder.name ?? RECENTLY_DELETED);

  const trail = useMemo(() => {
    if (spot.at === "shared") return [{ name: SHARED_WITH_ME, spot }];
    if (spot.at === "deleted") {
      const top = { name: RECENTLY_DELETED, spot: { at: "deleted" } as DriveSpot };
      return spot.inside ? [top, { name: spot.inside.folder.name, spot }] : [top];
    }
    const within = shown ? wayInto(shown.folder) : folderTrail(held, spot.space, spot.folder).map(({ id, name }) => ({ id, name }));
    return trailTo(held, spot.space, within, SHARED_WITH_ME);
  }, [held, spot, shown]);

  /* ---------- The viewer ---------- */

  const openViewer = useCallback((file: DriveFile, version?: number) => {
    const files = itemsRef.current.flatMap((item) => (item.type === "file" ? [item.file] : []));
    const index = files.findIndex((f) => f.id === file.id);
    const older = version !== undefined && version !== file.version ? version : undefined;
    setViewing(index < 0 ? { files: [file], index: 0, version: older } : { files, index, version: older });
  }, []);

  // A file opened from a link stands alone until its folder is listed:
  // then the files beside it are there for ← and →.
  useEffect(() => {
    if (!viewing?.linked) return;
    const file = viewing.files[viewing.index];
    if (!file || !byKey.has(`f:${file.id}`)) return;
    const files = items.flatMap((item) => (item.type === "file" ? [item.file] : []));
    const index = files.findIndex((f) => f.id === file.id);
    if (index >= 0) setViewing({ ...viewing, files, index, linked: false });
  }, [viewing, items, byKey]);

  const closeViewer = () => {
    if (!viewing) return;
    const file = viewing.files[viewing.index];
    setViewing(null);
    // Opened from the workspace's search: back there, not to the folder.
    if (viewing.from === "search") return host.backToSearch();
    if (file && byKey.has(`f:${file.id}`)) {
      setSelected(new Set([`f:${file.id}`]));
      setCursor(`f:${file.id}`);
      anchor.current = `f:${file.id}`;
    }
    requestAnimationFrame(() => body.current?.focus());
  };

  /** A file's row as it is now, wherever this view holds it. */
  const foundChanged = filtered.changed;
  const fileChanged = useCallback(
    (file: DriveFile) => {
      setListing((prev) => (prev ? { ...prev, files: prev.files.map((f) => (f.id === file.id ? file : f)) } : prev));
      setViewing((prev) => (prev ? { ...prev, files: prev.files.map((f) => (f.id === file.id ? file : f)) } : prev));
      foundChanged(file);
    },
    [foundChanged],
  );

  /* ---------- Refusals ---------- */

  /** Say a failure: the three the contract words in a dialog, any other in
   *  its own sentence. `name` is what it was about. */
  const refused = useCallback(
    (e: unknown, name: string) => {
      const code = e instanceof DriveRefused ? e.code : null;
      if (code === "too_large") setRefusal({ title: tooLargeTitle(name), body: errText(e) });
      else if (code === "full") setRefusal({ title: FULL_TITLE, body: errText(e), deleted: true });
      else if (code === "shared") setRefusal({ title: sharedTitle(name), body: SHARED_BODY });
      else {
        // Renamed or moved while this was asked: show it as it is now.
        if (code === "moved_on") reread({ folders: spot.at === "folder" ? spot.space : undefined });
        driveStore.fail(e);
      }
    },
    [reread, spot],
  );

  /* ---------- Links ---------- */

  /** A link's file, found: its folder behind, and the viewer over it at the
   *  version the link pins. */
  const openLinked = useCallback((file: DriveFile, version: number | null, how: Pick<Viewing, "comments" | "details" | "from" | "page"> = {}) => {
    if (version !== null && version > file.version) driveStore.note(linkNoVersion(file.name, version));
    const older = version !== null && version < file.version ? version : undefined;
    driveStore.go(spotOfFile(driveStore.get(), file), file.id);
    setViewing({ files: [file], index: 0, version: older, linked: true, key: Date.now(), ...how });
  }, []);

  // A Drive link clicked in a note, or opened from outside the app: read
  // where its file is now, and show it (*Links*). A mention's file is
  // found the same way, and opens with its Comments (*Comments*).
  const openTurn = useRef(0);
  useEffect(() => {
    const ask = held.opening;
    if (!ask || !ready || !drive) return;
    driveStore.opened();
    const turn = ++openTurn.current;
    void driveLinks.read(ask, true).then((got) => {
      if (turn !== openTurn.current) return;
      if (got.state === "found" && ask.how === "folder") {
        setViewing(null);
        driveStore.go(spotOfFile(driveStore.get(), got.file), got.file.id);
      } else if (got.state === "found") {
        openLinked(got.file, ask.version, {
          comments: ask.comments === true,
          details: ask.details === true,
          from: ask.from,
          page: ask.page,
        });
      } else if (got.state === "failed") driveStore.fail(new Error(got.error));
      // A notification's file that is gone, deleted or closed to this
      // person since: one sentence, and nothing to restore it for.
      else if (ask.told) driveStore.note(GONE);
      else if (got.state === "deleted") setLinkDeleted({ file: got.file, version: ask.version });
      else setRefusal({ title: LINK_CANT_OPEN_TITLE, body: LINK_CANT_OPEN_BODY });
    });
  }, [held.opening, ready, drive, openLinked]);

  const restoreLinked = async () => {
    const ask = linkDeleted;
    if (!drive || !ask) return;
    setLinkDeleted(null);
    try {
      const answer = await drive.fileRestore(root, ask.file.space, ask.file.id);
      driveLinks.forget(ask.file.id);
      void driveStore.refreshDeleted();
      await driveStore.refreshFolders(answer.file.space);
      driveStore.note(noteRestored(answer.file.name, placeOf(driveStore.get(), answer.file)));
      openLinked(answer.file, ask.version);
      driveStore.touch();
    } catch (e) {
      driveStore.fail(e);
    }
  };

  /** What the domain says of a file now; null when it could not be asked. */
  const infoOf = useCallback(
    (file: DriveFile): Promise<DriveFileInfo | null> => (drive ? drive.file(root, file.space, file.id).catch(() => null) : Promise.resolve(null)),
    [drive, root],
  );

  /** A replace of `file`: asked first when documents use it (*Replacing a
   *  file*), else it goes at once. `job`: the upload it answers. */
  const beforeReplace = useCallback(
    async (file: DriveFile, run: () => void, job?: string) => {
      const info = await infoOf(file);
      if (!info || info.usedIn.length === 0) return run();
      setReplaceAsks((prev) => [...prev, { file: info.file, uses: info.usedIn.length, more: info.usedInMore === true, run, job }]);
    },
    [infoOf],
  );

  /** A rename's links: the rounds after the first, while there is a next. */
  const linkRounds = useCallback(
    async (file: DriveFile, to: string, first: LinksAnswer | undefined) => {
      driveLinks.forget(file.id);
      if (!drive) return;
      try {
        // Never without end: a round that answers its own `next` is the last.
        for (let next = first?.next, rounds = 0; next !== undefined && rounds < 500; rounds += 1) {
          const round = await drive.linksWords(root, file.space, file.id, file.name, to, next);
          if (round.next === next) break;
          next = round.next;
        }
      } catch (e) {
        driveStore.fail(e);
      }
    },
    [drive, root],
  );

  /* ---------- Uploading ---------- */

  const start = useCallback(
    async (source: DriveSource, aim: DriveAim, as?: { folder: string; name: string }) => {
      if (!drive) return;
      try {
        const job = await drive.upload(root, source, aim);
        if (as) shownAs.current.set(job.id, as);
      } catch (e) {
        refused(e, source.name);
      }
    },
    [drive, root, refused],
  );

  const replace = useCallback(
    (c: Clash) => beforeReplace(c.existing, () => void start(c.source, { space: c.existing.space, file: c.existing.id }, { folder: c.existing.folder, name: c.existing.name })),
    [start, beforeReplace],
  );
  const keepBoth = useCallback((c: Clash) => start(c.source, { space: c.space, folder: c.folder, name: c.source.name, keepBoth: true }), [start]);

  /** Upload files into the folder shown. A name the listing holds is asked
   *  about first (*Replacing a file*, row 2); the rest go at once. What the
   *  listing does not hold, the worker asks at the commit. */
  const uploadHere = useCallback(
    (sources: DriveSource[]) => {
      if (spot.at !== "folder" || sources.length === 0) return;
      const taken = new Map<string, DriveFile>();
      for (const item of itemsRef.current) if (item.type === "file") taken.set(item.name, item.file);
      const found: Clash[] = [];
      for (const source of sources) {
        const existing = taken.get(source.name);
        if (existing) found.push({ source, existing, space: spot.space, folder: spot.folder });
        else void start(source, { space: spot.space, folder: spot.folder });
      }
      if (found.length === 1) setClashes((prev) => [...prev, found[0]]);
      else if (found.length > 1) setSeveral({ clashes: found, all: sources.length });
    },
    [spot, start],
  );

  const pick = async () => {
    if (!drive) return;
    try {
      const sources = await drive.pickFiles();
      if (sources) uploadHere(sources);
    } catch (e) {
      driveStore.fail(e);
    }
  };

  /** One answer for several names: for all of them, or for the first, the
   *  others then asked one at a time. */
  const answerSeveral = (answer: ((c: Clash) => unknown) | null, forAll: boolean) => {
    if (!several) return;
    const [first, ...rest] = several.clashes;
    setSeveral(null);
    if (forAll) {
      if (answer) several.clashes.forEach((c) => void answer(c));
      return;
    }
    if (answer) void answer(first);
    setClashes((prev) => [...prev, ...rest]);
  };

  const answerClash = (answer: ((c: Clash) => unknown) | null) => {
    const [first, ...rest] = clashes;
    setClashes(rest);
    if (first && answer) void answer(first);
  };

  // An upload landed: the folder as it is now, and the note.
  useEffect(() => {
    return drive?.onUploaded((e) => {
      if (e.root !== root) return;
      const c = e.committed;
      const as = shownAs.current.get(e.job.id);
      shownAs.current.delete(e.job.id);
      const now = driveStore.get();
      const here = now.spot;
      if (here.at === "folder" && (c.file.space === here.space || now.seats[c.file.space] !== undefined)) reread();
      const show = () => driveStore.go(spotOfFile(driveStore.get(), c.file), c.file.id);
      if (c.unchanged) driveStore.note(noteSameVersion(c.file.name));
      else if (c.keptBoth) driveStore.note(noteKeptBoth(c.file.name));
      else if (!c.created) {
        if (as && (as.folder !== c.file.folder || as.name !== c.file.name)) {
          // Renamed or moved meanwhile: the note says where it is.
          void driveStore.refreshFolders(c.file.space).then(() => {
            const way = folderTrail(driveStore.get(), c.file.space, c.file.folder).map((f) => f.name);
            driveStore.note(noteUpdated(c.file.name, c.file.version, way.join("/") || spaceName(driveStore.get(), c.file.space)));
          });
        } else driveStore.note(noteUpdated(c.file.name, c.file.version), { label: SHOW_VERSIONS, run: show });
      }
    });
  }, [drive, root, reread]);

  // The question the first upload that stopped is asking.
  const asking = useMemo(
    () => uploads.jobs.find((j) => j.state === "asking" && j.question && ASKED_CODES.includes(j.question.code) && !snoozed.has(j.id)) ?? null,
    [uploads.jobs, snoozed],
  );

  const answerJob = (job: DriveUploadJob, answer: DriveAnswer | null) => {
    if (!drive) return;
    void (answer ? drive.answer(root, job.id, answer) : drive.cancel(root, job.id)).catch((e) => driveStore.fail(e));
  };

  /* ---------- Files from another app ---------- */

  const dropRef = useRef<(sources: DriveSource[], folders: number, x: number, y: number) => void>(() => {});
  dropRef.current = (sources, folders, x, y) => {
    if (folders > 0) driveStore.note(FOLDERS_NOT_TAKEN);
    if (sources.length === 0) return;
    const under = document.elementFromPoint(x, y);
    const onFile = under?.closest<HTMLElement>("[data-drive-versions]")?.dataset.driveVersions ?? under?.closest<HTMLElement>("[data-drive-file]")?.dataset.driveFile;
    if (onFile) {
      const file =
        itemsRef.current.flatMap((item) => (item.type === "file" && item.file.id === onFile ? [item.file] : []))[0] ??
        viewing?.files.find((f) => f.id === onFile);
      if (!file) return;
      if (sources.length > 1) return driveStore.note(ONE_FILE_A_VERSION);
      void beforeReplace(file, () => void start(sources[0], { space: file.space, file: file.id }, { folder: file.folder, name: file.name }));
      return;
    }
    if (!viewing) uploadHere(sources);
  };
  const viewingNow = useRef(false);
  viewingNow.current = viewing !== null;
  const canDropHere = spot.at === "folder" && ready;
  const canDropRef = useRef(canDropHere);
  canDropRef.current = canDropHere;

  useEffect(() => {
    return drive?.onDrag((drag) => {
      if (drag.type === "leave") return setDropOver(null);
      const under = document.elementFromPoint(drag.x, drag.y);
      // Over a note, or the picker a note opened, the files are the
      // note's (driveEmbedView.ts, DriveEmbedPicker.tsx).
      if (under?.closest(".ProseMirror, [data-drive-picker]")) return setDropOver(null);
      const file = under?.closest<HTMLElement>("[data-drive-versions]")?.dataset.driveVersions ?? under?.closest<HTMLElement>("[data-drive-file]")?.dataset.driveFile ?? null;
      if (drag.type === "over") {
        // Over the viewer only its Versions take a drop.
        const over = file !== null ? { file } : viewingNow.current || !canDropRef.current ? null : { file: null };
        setDropOver((prev) => ((prev === null ? over === null : over !== null && prev.file === over.file) ? prev : over));
        return;
      }
      setDropOver(null);
      dropRef.current(drag.sources, drag.folders, drag.x, drag.y);
    });
  }, [drive]);

  /* ---------- Changes ---------- */

  /** Delete a selection: asked first when documents use a file of it
   *  (*Replacing a file*); a delete of what nothing uses asks nothing. A
   *  folder is never asked about: what it takes is not listed here. */
  const removeItems = async (which: DriveItem[]) => {
    if (!drive || which.length === 0) return;
    const files = which.flatMap((item) => (item.type === "file" ? [item.file] : []));
    const used: DeleteAsk["used"] = [];
    for (let at = 0; at < files.length; at += USES_AT_ONCE) {
      const infos = await Promise.all(files.slice(at, at + USES_AT_ONCE).map(infoOf));
      for (const info of infos) {
        if (info && info.usedIn.length > 0) used.push({ name: info.file.name, uses: info.usedIn.length, more: info.usedInMore === true });
      }
    }
    if (used.length > 0) setDeleteAsk({ items: which, used });
    else await removeNow(which);
  };

  const removeNow = async (which: DriveItem[]) => {
    if (!drive || which.length === 0) return;
    const done: DriveItem[] = [];
    let space: string | undefined;
    try {
      for (const item of which) {
        if (item.type === "share" || (item.type === "file" && item.share)) await drive.shareDelete(root, (item.share as DriveShare).id);
        else if (item.type === "file") await drive.fileDelete(root, item.file.space, item.file.id);
        else {
          await drive.folderDelete(root, item.space, item.folder.id);
          space = item.space;
        }
        done.push(item);
      }
    } catch (e) {
      refused(e, which[done.length]?.name ?? "");
    }
    if (done.length === 0) return;
    setSelected(new Set());
    for (const item of done) if (item.type === "file") driveLinks.forget(item.file.id);
    // Gone from the folder at once; the listing read after says the same.
    const went = new Set(done.map((item) => item.key));
    setListing((prev) =>
      prev
        ? {
            ...prev,
            folders: prev.folders.filter((f) => !went.has(`d:${f.id}`)),
            files: prev.files.filter((f) => !went.has(`f:${f.id}`)),
            shares: prev.shares.filter((s) => !went.has(`s:${s.id}`) && !(s.file && went.has(`f:${s.file.id}`))),
          }
        : prev,
    );
    reread({ folders: space, deleted: true });
    if (done.some((item) => item.type === "share" || (item.type === "file" && item.share))) void driveStore.refreshPlaces();
    const undo = async () => {
      try {
        for (const item of done) {
          if (item.type === "share" || (item.type === "file" && item.share)) await drive.shareRestore(root, (item.share as DriveShare).id);
          else if (item.type === "file") await drive.fileRestore(root, item.file.space, item.file.id);
          else await drive.folderRestore(root, item.space, item.folder.id);
        }
      } catch (e) {
        driveStore.fail(e);
      }
      for (const item of done) if (item.type === "file") driveLinks.forget(item.file.id);
      driveStore.touch();
      if (space !== undefined) void driveStore.refreshFolders(space);
      void driveStore.refreshDeleted();
      void driveStore.refreshPlaces();
    };
    driveStore.note(done.length === 1 ? noteDeleted(done[0].name) : noteDeletedSeveral(done.length), { label: UNDO, run: () => void undo() });
  };

  /** The panel or the viewer deleted the file itself. */
  const fileDeleted = (file: DriveFile) => {
    setViewing(null);
    setSelected(new Set());
    reread({ deleted: true });
    const share = held.shares[file.space]?.kind === "file" ? held.shares[file.space] : null;
    if (share) void driveStore.refreshPlaces();
    driveStore.note(noteDeleted(file.name), {
      label: UNDO,
      run: () =>
        void (share ? drive?.shareRestore(root, share.id) : drive?.fileRestore(root, file.space, file.id))?.then(
          () => {
            driveLinks.forget(file.id);
            driveStore.go(spotOfFile(driveStore.get(), file), file.id);
            driveStore.touch();
            void driveStore.refreshDeleted();
            void driveStore.refreshPlaces();
          },
          (e) => driveStore.fail(e),
        ),
    });
  };

  /** The panel or the viewer changed the file: its row, and the note when a
   *  version was made current. */
  const panelChanged = (file: DriveFile, was: DriveFile | undefined) => {
    fileChanged(file);
    if (was && file.space !== was.space) reread();
    else if (was && file.version > was.version && file.by === meId) {
      driveStore.note(noteUpdated(file.name, file.version), { label: SHOW_VERSIONS, run: () => driveStore.go(spotOfFile(driveStore.get(), file), file.id) });
    }
  };

  const rename = async (item: DriveItem, name: string) => {
    if (!drive) return;
    try {
      if (item.type === "share") await drive.shareRename(root, item.share.id, name);
      else if (item.type === "file") {
        const answer = await drive.fileChange(root, item.file.space, item.file.id, { name });
        // The links that showed the old name say the new one, in rounds.
        void linkRounds(item.file, answer.file.name, answer.links);
      } else await drive.folderChange(root, item.space, item.folder.id, { name });
    } catch (e) {
      // Renamed or moved while this was asked: show it as it is now.
      if (e instanceof DriveRefused && e.code === "moved_on") reread({ folders: spot.at === "folder" ? spot.space : undefined });
      throw e;
    }
    setNaming(null);
    reread({ folders: item.type === "folder" ? item.space : undefined });
    if (item.type !== "folder") void driveStore.refreshPlaces();
  };

  const newFolder = async (name: string) => {
    if (!drive || spot.at !== "folder") return;
    const made = await drive.folderNew(root, spot.space, spot.folder, name);
    setNaming(null);
    reread({ folders: spot.space });
    setSelected(new Set([`d:${made.id}`]));
    setCursor(`d:${made.id}`);
  };

  /** What of a selection can move: a folder, a file, and a Drive share
   *  where its section is shown — its people move it, never to Library,
   *  where nothing is shared. In Shared with me nothing moves. */
  const movable = (which: DriveItem[], to?: { space: string }): DriveItem[] =>
    which.filter((item) =>
      item.type === "folder" || (item.type === "file" && !item.share)
        ? true
        : spot.at === "folder" && sectionOf(held, spot.space) !== null && (to === undefined || to.space !== ""),
    );

  const moveItems = async (which: DriveItem[], from: string, to: { space: string; folder: string }) => {
    if (!drive) return;
    let at = 0;
    try {
      for (const item of which) {
        const share = item.type === "share" ? item.share : item.type === "file" ? item.share : undefined;
        if (share) {
          await drive.sharePlace(root, share.id, to);
        } else if (item.type === "file") {
          if (to.space === from) await drive.fileChange(root, from, item.file.id, { folder: to.folder });
          else await drive.fileMove(root, from, item.file.id, to);
        } else if (item.type === "folder") {
          if (to.space === from) await drive.folderChange(root, from, item.folder.id, { parent: to.folder });
          else await drive.folderMove(root, from, item.folder.id, to);
        }
        at += 1;
      }
    } catch (e) {
      refused(e, which[at]?.name ?? "");
    }
    setSelected(new Set());
    // A card says where a file is: read again the next time it shows.
    for (const item of which) if (item.type === "file") driveLinks.forget(item.file.id);
    reread({ folders: from });
    if (to.space !== from) void driveStore.refreshFolders(to.space);
    if (which.some((item) => item.type === "share" || (item.type === "file" && item.share))) void driveStore.refreshPlaces();
  };

  /** Move a selection to a folder: at once inside its section, after the
   *  question when other people will see it there. */
  const moveTo = (which: DriveItem[], to: { space: string; folder: string }) => {
    if (spot.at !== "folder") return;
    const going = movable(which, to).filter((item) => !(item.type === "folder" && item.folder.id === to.folder));
    if (going.length === 0 || (to.space === spot.space && to.folder === spot.folder)) return;
    if (to.space === spot.space) void moveItems(going, spot.space, to);
    else setMoveAsk({ items: going, from: spot.space, to });
  };

  /** The move's question: who will see it there, and who does today. */
  const moveWords = (ask: MoveAsk): { title: string; body: string; button: string } => {
    const toName = spaceName(held, ask.to.space);
    const one = ask.items.length === 1 ? ask.items[0] : null;
    const what = one ? (one.type === "file" ? "it" : "everything in it") : "them";
    const toSection = sectionOf(held, ask.to.space);
    const fromSection = sectionOf(held, ask.from);
    const will =
      toSection?.kind === "library"
        ? moveToEveryone(held.workspace, what)
        : toSection?.kind === "private"
          ? moveToOnlyYou(what)
          : moveToPeople(othersIn(held, ask.to.space, meId, names.plain), toName, what);
    const today =
      fromSection?.kind === "library"
        ? TODAY_EVERYONE(held.workspace)
        : fromSection?.kind === "private"
          ? TODAY_ONLY_YOU
          : todayPeople(othersIn(held, ask.from, meId, names.plain), spaceName(held, ask.from));
    return { title: moveTitle(one ? one.name : itemsWords(ask.items.length), toName), body: `${will} ${today}`, button: moveButton(toName) };
  };

  const shareTargetOf = (item: DriveItem): DriveShareTarget | null => {
    if (spot.at === "folder" && section?.kind === "library" && item.type !== "share" && !(item.type === "file" && item.share)) return null;
    if (item.type === "share") return { name: item.name, parent: "", item: { folder: "" }, share: item.share, owner: item.share.owner };
    if (item.type === "file" && item.share) return { name: item.name, parent: "", item: { file: item.file.id }, share: item.share, owner: item.share.owner };
    if (spot.at !== "folder") return null;
    const owner = section?.kind === "private" ? (meId ?? "") : (hereShare?.owner ?? "");
    return item.type === "file"
      ? { name: item.name, parent: item.file.space, item: { file: item.file.id }, share: null, owner }
      : { name: item.name, parent: item.space, item: { folder: item.folder.id }, share: null, owner };
  };

  const download = async (file: DriveFile) => {
    if (!drive) return;
    try {
      const saved = await drive.download(root, { space: file.space, file: file.id, version: file.version, name: file.name });
      // Downloaded to open it: its current version is seen from now on.
      if (saved && file.seen !== undefined && (file.seen ?? 0) < file.version) {
        await drive.seen(root, file.space, file.id, file.version).catch(() => {});
        fileChanged({ ...file, seen: file.version });
      }
    } catch (e) {
      driveStore.fail(e);
    }
  };

  /* ---------- Selecting, opening, the menu ---------- */

  const open = (item: DriveItem) => {
    if (item.type === "file") openViewer(item.file);
    else if (item.type === "share") driveStore.go({ at: "folder", space: item.share.id, folder: "" });
    else driveStore.go({ at: "folder", space: item.space, folder: item.folder.id });
  };

  const press = (item: DriveItem, e: React.MouseEvent) => {
    // The press that ended a drag is not a click on what it started on.
    if (Date.now() - dragEnded.current < 250) return;
    e.stopPropagation();
    if (e.shiftKey && anchor.current && byKey.has(anchor.current)) {
      const from = items.findIndex((i) => i.key === anchor.current);
      const to = items.findIndex((i) => i.key === item.key);
      setSelected(new Set(items.slice(Math.min(from, to), Math.max(from, to) + 1).map((i) => i.key)));
    } else if (e.metaKey || e.ctrlKey) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(item.key)) next.delete(item.key);
        else next.add(item.key);
        return next;
      });
      anchor.current = item.key;
    } else {
      setSelected(new Set([item.key]));
      anchor.current = item.key;
    }
    setCursor(item.key);
  };

  const moveMenu = (which: DriveItem[]): ContextMenuItem[] => {
    if (spot.at !== "folder" || movable(which).length === 0) return [];
    const others = (held.places?.sections ?? []).filter((s) => s.space !== spot.space && movable(which, s).length > 0);
    if (others.length === 0) return [];
    return [{ label: MOVE_TO, more: others.map((s) => ({ label: s.name, onClick: () => moveTo(which, { space: s.space, folder: "" }) })) }];
  };

  /** What *Copy path* copies for a thing shown, null when nothing can say it. */
  const pathOf = (item: DriveItem): string | null => {
    if (item.type === "share") return drivePath(held, item.share.id, [], true);
    const here = shown ? wayInto(shown.folder) : [];
    return item.type === "folder"
      ? drivePath(held, item.space, [...here.map((f) => f.name), item.name], true)
      : driveFilePath(held, item.file, item.found?.trail ?? here);
  };
  const copyPathItem = (path: string | null) => (path === null ? [] : [{ label: COPY_PATH, onClick: () => driveStore.copyPath(path) }]);

  const menuFor = (item: DriveItem, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const which = selected.has(item.key) ? chosen : [item];
    if (!selected.has(item.key)) {
      setSelected(new Set([item.key]));
      setCursor(item.key);
      anchor.current = item.key;
    }
    const one = which.length === 1;
    // A found file is shared and moved from its own folder, which says who
    // has it: here it is opened, renamed and deleted.
    const target = one && !flat ? shareTargetOf(item) : null;
    // What was shared with this person is its owner's to delete.
    const mine = which.filter((i) => !(spot.at === "shared" && (i.type === "share" || (i.type === "file" && i.share))));
    setMenu({
      x: e.clientX,
      y: e.clientY,
      groups: [
        one
          ? [
              { label: OPEN, onClick: () => open(item) },
              ...(item.type === "file" ? [{ label: COPY_LINK, onClick: () => void driveStore.copyLink(item.file) }] : []),
              ...copyPathItem(pathOf(item)),
              ...(item.type === "file" ? [{ label: DOWNLOAD, onClick: () => void download(item.file) }] : []),
            ]
          : [],
        [
          ...(one ? [{ label: RENAME, keys: backend.device === "Mac" ? "↩" : "F2", onClick: () => setNaming({ kind: "rename", item }) }] : []),
          ...(target ? [{ label: SHARE, onClick: () => setShareFor(target) }] : []),
          ...(flat ? [] : moveMenu(which)),
          ...(flat && one && item.type === "file" ? [{ label: SHOW_IN_FOLDER, onClick: () => showInFolder(item.file) }] : []),
        ],
        mine.length > 0 ? [{ label: DELETE, danger: true, keys: keys("⌘⌫"), onClick: () => void removeItems(mine) }] : [],
      ],
    });
  };

  /** A found file in its own folder, selected: the filter is put away. */
  const showInFolder = (file: DriveFile) => {
    filtered.clear();
    driveStore.go(spotOfFile(held, file), file.id);
  };

  const menuForFolder = (e: React.MouseEvent) => {
    e.preventDefault();
    if (spot.at !== "folder" || !ready) return;
    setSelected(new Set());
    setMenu({
      x: e.clientX,
      y: e.clientY,
      groups: [
        [
          ...(hereShare?.kind === "file" ? [] : [{ label: NEW_FOLDER, onClick: () => setNaming({ kind: "new" }) }]),
          { label: `${UPLOAD}…`, onClick: () => void pick() },
        ],
        [
          ...(shown ? copyPathItem(drivePath(held, spot.space, wayInto(shown.folder).map((f) => f.name), true)) : []),
          { label: REFRESH, onClick: () => void refresh() },
        ],
      ],
    });
  };

  const refresh = async () => {
    await driveStore.refresh();
    await readListing();
  };

  /* ---------- Keys ---------- */

  const stepFrom = (key: string | null, dir: "left" | "right" | "up" | "down"): string | null => {
    const list = items;
    if (list.length === 0) return null;
    const index = key ? list.findIndex((i) => i.key === key) : -1;
    if (index < 0) return list[0].key;
    if (view === "list" || spot.at === "shared") {
      const next = dir === "up" || dir === "left" ? index - 1 : index + 1;
      return list[Math.max(0, Math.min(list.length - 1, next))].key;
    }
    if (dir === "left") return list[Math.max(0, index - 1)].key;
    if (dir === "right") return list[Math.min(list.length - 1, index + 1)].key;
    // Up and down: the tile nearest beneath or above, by where they lie.
    const here = document.getElementById(itemId(list[index].key))?.getBoundingClientRect();
    if (!here) return key;
    let best: { key: string; row: number; off: number } | null = null;
    for (const item of list) {
      const rect = document.getElementById(itemId(item.key))?.getBoundingClientRect();
      if (!rect) continue;
      const row = dir === "down" ? rect.top - here.top : here.top - rect.top;
      if (row < 4) continue;
      const off = Math.abs(rect.left - here.left);
      if (!best || row < best.row - 4 || (Math.abs(row - best.row) <= 4 && off < best.off)) best = { key: item.key, row, off };
    }
    return best?.key ?? key;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (viewing || e.defaultPrevented || e.nativeEvent.isComposing || spot.at === "deleted") return;
    const mod = e.metaKey || e.ctrlKey;
    const current = cursor ? (byKey.get(cursor) ?? null) : null;
    const arrows: Record<string, "left" | "right" | "up" | "down"> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    const select = (key: string | null, extend: boolean) => {
      if (!key) return;
      if (extend && anchor.current && byKey.has(anchor.current)) {
        const from = items.findIndex((i) => i.key === anchor.current);
        const to = items.findIndex((i) => i.key === key);
        setSelected(new Set(items.slice(Math.min(from, to), Math.max(from, to) + 1).map((i) => i.key)));
      } else {
        setSelected(new Set([key]));
        anchor.current = key;
      }
      setCursor(key);
      requestAnimationFrame(() => document.getElementById(itemId(key))?.scrollIntoView({ block: "nearest" }));
    };
    if (mod && e.key === "ArrowUp") {
      // ⌘↑: the folder above, as Finder goes.
      e.preventDefault();
      if (trail.length > 1) driveStore.go(trail[trail.length - 2].spot);
    } else if ((mod && (e.key === "ArrowDown" || e.key.toLowerCase() === "o")) && current) {
      e.preventDefault();
      open(current);
    } else if (e.key in arrows && !mod) {
      e.preventDefault();
      select(stepFrom(cursor, arrows[e.key]), e.shiftKey);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      select(items[e.key === "Home" ? 0 : items.length - 1]?.key ?? null, e.shiftKey);
    } else if (e.key === " " && current) {
      // Space opens the selected file in the viewer, and a folder.
      e.preventDefault();
      open(current);
    } else if (e.key === "Enter" && current && chosen.length === 1) {
      // Finder renames on Return; a browser opens, and renames on F2.
      e.preventDefault();
      if (backend.device === "Mac") setNaming({ kind: "rename", item: current });
      else open(current);
    } else if (e.key === "F2" && current && chosen.length === 1) {
      e.preventDefault();
      setNaming({ kind: "rename", item: current });
    } else if ((e.key === "Delete" || (mod && e.key === "Backspace")) && chosen.length > 0) {
      e.preventDefault();
      void removeItems(chosen.filter((i) => !(spot.at === "shared" && (i.type === "share" || (i.type === "file" && i.share)))));
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(new Set(items.map((i) => i.key)));
    } else if (e.key === "Escape" && selected.size > 0) {
      e.preventDefault();
      setSelected(new Set());
      setCursor(null);
    } else if (e.key.length === 1 && !mod && !e.altKey && e.key !== " ") {
      // Letters typed in a row jump to the first name that starts with them.
      const now = Date.now();
      typed.current = { text: now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text + e.key.toLowerCase() : e.key.toLowerCase(), at: now };
      const found = items.find((i) => i.name.toLowerCase().startsWith(typed.current.text));
      if (found) select(found.key, false);
    }
  };

  /* ---------- Moving by the pointer ---------- */

  const grab = (item: DriveItem, e: React.PointerEvent) => {
    // What a filter found is moved from its own folder.
    if (flat) return;
    if (e.button !== 0 || spot.at !== "folder" || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const from = { x: e.clientX, y: e.clientY };
    const carried = movable(selected.has(item.key) ? chosen : [item]);
    if (carried.length === 0) return;
    const folders = new Set(carried.flatMap((i) => (i.type === "folder" ? [i.folder.id] : [])));
    // One file can be carried out of the Drive too: rested on a tab, the
    // tab comes to the front, and dropped in its note it is linked there.
    const linkable = carried.length === 1 && carried[0].type === "file" ? carried[0].file : null;
    let started = false;
    let over: HTMLElement | null = null;
    let into: { space: string; folder: string } | null = null;
    let springTab: HTMLElement | null = null;
    let springTimer = 0;
    // The ghost once the Drive has made room for the documents.
    let outside: HTMLDivElement | null = null;
    const spring = (tab: HTMLElement | null) => {
      if (tab === springTab) return;
      window.clearTimeout(springTimer);
      springTab = tab;
      if (!tab) return;
      springTimer = window.setTimeout(() => {
        tab.querySelector<HTMLElement>(".tab-main")?.click();
        host.showDocuments();
      }, SPRING_MS);
    };
    const carry = (ev: PointerEvent, label: string | null) => {
      const mine = ghost.current?.isConnected ? ghost.current : null;
      if (!mine && !outside && linkable) {
        outside = document.createElement("div");
        outside.className = "tree-drag-ghost";
        outside.setAttribute("aria-hidden", "true");
        document.body.appendChild(outside);
      }
      const el = mine ?? outside;
      if (!el) return;
      el.style.transform = `translate(${ev.clientX + 14}px, ${ev.clientY + 16}px)`;
      if (el === outside) outside.textContent = label ?? linkable?.name ?? "";
      else {
        const words = el.querySelector(".tree-drag-ghost-label");
        if (words && label !== null) words.textContent = label;
        else if (words && words.textContent !== carriedName) words.textContent = carriedName;
      }
    };
    const carriedName = carried.length === 1 ? carried[0].name : itemsWords(carried.length);
    const mark = (el: HTMLElement | null) => {
      if (over === el) return;
      over?.removeAttribute("data-drive-over");
      over = el;
      el?.setAttribute("data-drive-over", "");
    };
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_THRESHOLD_PX) return;
        started = true;
        if (!selected.has(item.key)) {
          setSelected(new Set([item.key]));
          setCursor(item.key);
          anchor.current = item.key;
        }
        setMoving(new Set(carried.map((i) => i.key)));
        document.body.classList.add("is-drive-moving");
      }
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      // Over a note: where the link would go is marked, and the ghost says so.
      const note = linkable ? noteUnder(ev.clientX, ev.clientY, true) : null;
      if (linkable) spring(under?.closest<HTMLElement>("[data-tab-id]") ?? null);
      carry(ev, note ? (note.empty ? dropToEmbed : dropToLink)(linkable?.name ?? "") : null);
      const el = under?.closest<HTMLElement>("[data-drive-into]") ?? null;
      const [space, folder] = el?.dataset.driveInto?.split("|") ?? [];
      // Never into itself, and never to where it already is.
      const fine = el !== null && space !== undefined && !folders.has(folder ?? "") && !(space === spot.space && (folder ?? "") === spot.folder);
      into = fine ? { space, folder: folder ?? "" } : null;
      mark(fine ? el : null);
      ghost.current?.classList.toggle("is-invalid", !fine && !note && !springTab);
    };
    const end = (ev: PointerEvent | KeyboardEvent) => {
      if (ev instanceof KeyboardEvent && ev.key !== "Escape") return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", end, true);
      mark(null);
      window.clearTimeout(springTimer);
      outside?.remove();
      noteUnder(0, 0, false);
      if (!started) return;
      document.body.classList.remove("is-drive-moving");
      dragEnded.current = Date.now();
      setMoving(null);
      if (ev instanceof KeyboardEvent) ev.preventDefault();
      else if (ev.type === "pointerup" && into) moveTo(carried, into);
      else if (ev.type === "pointerup" && linkable) {
        const at = noteUnder((ev as PointerEvent).clientX, (ev as PointerEvent).clientY, false);
        if (at) void linkInto(linkable, at);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", end, true);
  };

  /** A file dropped in a note: its link there, named by the file. */
  const linkInto = async (file: DriveFile, at: NonNullable<ReturnType<typeof noteUnder>>) => {
    if (!drive) return;
    try {
      const url = await drive.copyLink(root, file.space, file.id);
      driveLinks.saw(file, sectionOf(driveStore.get(), file.space) ? placeOf(driveStore.get(), file) : undefined);
      dropFileLink(at, file.name, url);
    } catch (e) {
      driveStore.fail(e);
    }
  };

  /* ---------- Notes ---------- */

  // A note leaves on its own, at the time it was given when it was said.
  useEffect(() => {
    if (held.notes.length === 0) return;
    const now = Date.now();
    const timers = held.notes.map((n) => window.setTimeout(() => driveStore.dismissNote(n.id), Math.max(0, n.until - now)));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [held.notes]);

  /* ---------- Drawing ---------- */

  const setViewKept = (next: "grid" | "list") => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Not kept: the grid next time.
    }
  };

  if (!drive) return null;

  const notes = (
    <div className="drive-notes" aria-live="polite">
      {held.notes.map((note) => (
        <div key={note.id} className={`drive-note${note.tone === "error" ? " is-error" : ""}`} role="status" data-testid="drive-note">
          <span>{note.text}</span>
          {note.action && (
            <button
              type="button"
              className="drive-note-act"
              onClick={() => {
                note.action?.run();
                driveStore.dismissNote(note.id);
              }}
            >
              {note.action.label}
            </button>
          )}
          <button type="button" className="drive-note-x" aria-label={DISMISS} onClick={() => driveStore.dismissNote(note.id)}>
            <DriveIcon name="x" size={12} />
          </button>
        </div>
      ))}
    </div>
  );

  if (held.status === "needs-worker") {
    return (
      <section className="drive" aria-label="Drive" data-testid="drive">
        <div className="drive-blank">
          <DriveIcon name="drive" size={32} className="is-thin" />
          <span data-testid="drive-main-needs-worker">{NEEDS_WORKER}</span>
        </div>
      </section>
    );
  }

  const isFolder = spot.at === "folder";
  const sharedFileHere = hereShare?.kind === "file";
  const empty = isFolder && !flat && shown !== null && items.length === 0 && arriving.length === 0;
  const moveSays = moveAsk ? moveWords(moveAsk) : null;
  const carriedLabel = moving ? (moving.size === 1 ? (byKey.get([...moving][0])?.name ?? "") : itemsWords(moving.size)) : "";
  const askFile = asking?.question?.body.file as DriveFile | undefined;
  const askCurrent = asking?.question?.body.current as DriveCurrent | undefined;

  return (
    <DriveHostContext.Provider value={host}>
    <section className={`drive${dropOver && dropOver.file === null ? " is-dropping" : ""}`} aria-label="Drive" data-testid="drive">
      <div className="drive-main">
        <header className="drive-head">
          <nav className="drive-trail" aria-label="Folders">
            {trail.map((step, i) => {
              const last = i === trail.length - 1;
              return (
                <span key={`${i}:${step.name}`} className="drive-trail-step">
                  {i > 0 && <DriveIcon name="chev" className="drive-muted" />}
                  {last ? (
                    <strong aria-current="page" data-testid="drive-here">
                      {step.name}
                    </strong>
                  ) : (
                    <button
                      type="button"
                      className="drive-crumb"
                      data-drive-into={step.spot.at === "folder" ? intoAttr(step.spot.space, step.spot.folder) : undefined}
                      onClick={() => driveStore.go(step.spot)}
                    >
                      {step.name}
                    </button>
                  )}
                </span>
              );
            })}
          </nav>
          {isFolder && ready && (
            <>
              <button type="button" className="drive-btn is-ghost is-icon" aria-label={REFRESH} title={REFRESH} onClick={() => void refresh()}>
                <DriveIcon name="refresh" />
              </button>
              <div className="drive-seg" role="group" aria-label={VIEW_LABEL}>
                <button type="button" className={view === "grid" ? "is-on" : ""} aria-label={VIEW_GRID} aria-pressed={view === "grid"} title={VIEW_GRID} onClick={() => setViewKept("grid")}>
                  <DriveIcon name="grid" />
                </button>
                <button type="button" className={view === "list" ? "is-on" : ""} aria-label={VIEW_LIST} aria-pressed={view === "list"} title={VIEW_LIST} onClick={() => setViewKept("list")}>
                  <DriveIcon name="list" />
                </button>
              </div>
              {!sharedFileHere && (
                <button type="button" className="drive-btn" data-testid="drive-new-folder" onClick={() => setNaming({ kind: "new" })}>
                  {NEW_FOLDER}
                </button>
              )}
              <button type="button" className="drive-btn is-primary" data-testid="drive-upload" onClick={() => void pick()}>
                <DriveIcon name="up" />
                {UPLOAD}
              </button>
            </>
          )}
        </header>

        {isFolder && ready && !sharedFileHere && (
          <DriveFilterBar filtered={filtered} hereName={hereName} top={spot.folder === ""} list={tagList} names={names} />
        )}

        <div
          ref={body}
          className="drive-body"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onClick={() => {
            setSelected(new Set());
            setCursor(null);
          }}
          onContextMenu={menuForFolder}
          data-testid="drive-body"
        >
          {held.status === "failed" && <p className="drive-error-ink">{held.error}</p>}
          {held.status === "loading" && <p className="drive-muted">{DRIVE_LOADING}</p>}
          {ready && isFolder && listError && (
            <p className="drive-error-ink" role="alert">
              {listError}
            </p>
          )}
          {ready && isFolder && !flat && !shown && !listError && <p className="drive-muted">{DRIVE_LOADING}</p>}
          {ready && flat && filtered.error && (
            <p className="drive-error-ink" role="alert" data-testid="drive-filter-error">
              {filtered.error}
            </p>
          )}
          {ready && flat && !filtered.error && filtered.found === null && <p className="drive-muted">{DRIVE_LOADING}</p>}
          {ready && flat && !filtered.error && filtered.found !== null && items.length === 0 && (
            <div className="drive-blank" data-testid="drive-filter-none">
              <DriveIcon name="search" size={32} className="is-thin" />
              <strong>{NO_MATCH}</strong>
              <span>{noMatchLine(filtered.filter.whole ? null : hereName)}</span>
              <div className="drive-blank-acts">
                {!filtered.filter.whole && (
                  <button type="button" className="drive-btn is-primary" data-testid="drive-filter-widen" onClick={() => filtered.set({ whole: true })}>
                    {LOOK_WHOLE_DRIVE}
                  </button>
                )}
                <button type="button" className="drive-btn" onClick={filtered.clear}>
                  {CLEAR_FILTERS}
                </button>
              </div>
            </div>
          )}
          {ready && flat && items.length > 0 && (
            <DriveFolderView
              root={root}
              view={view}
              label={hereName}
              items={items}
              arriving={[]}
              uploading={uploading}
              selected={selected}
              cursor={cursor}
              dropFile={dropOver?.file ?? null}
              moving={null}
              names={names}
              tags={tagList}
              onPress={press}
              onOpen={open}
              onMenu={menuFor}
              onGrab={grab}
            />
          )}
          {ready && empty && (
            <div className="drive-blank" data-testid="drive-empty">
              <DriveIcon name="up" size={32} />
              <strong>{EMPTY_TITLE}</strong>
              <span>{EMPTY_LINE}</span>
            </div>
          )}
          {ready && isFolder && !flat && shown && !empty && (
            <DriveFolderView
              root={root}
              view={view}
              label={hereName}
              items={items}
              tags={tagList}
              arriving={arriving}
              uploading={uploading}
              selected={selected}
              cursor={cursor}
              dropFile={dropOver?.file ?? null}
              moving={moving}
              names={names}
              onPress={press}
              onOpen={open}
              onMenu={menuFor}
              onGrab={grab}
            />
          )}
          {ready && isFolder && !flat && shown?.next !== undefined && (
            <div ref={more} className="drive-muted drive-more">
              {LOADING_MORE}
            </div>
          )}
          {ready && spot.at === "shared" && (
            <>
              <p className="drive-muted drive-lead">{SHARED_HEAD}</p>
              <DriveFolderView
                root={root}
                view="list"
                shared
                label={SHARED_WITH_ME}
                items={items}
                arriving={[]}
                uploading={uploading}
                selected={selected}
                cursor={cursor}
                dropFile={dropOver?.file ?? null}
                moving={null}
                names={names}
                onPress={press}
                onOpen={open}
                onMenu={menuFor}
                onGrab={grab}
              />
            </>
          )}
          {ready && spot.at === "deleted" && <DriveDeleted root={root} names={names} inside={spot.inside} />}
        </div>

        {dropOver && dropOver.file === null && isFolder && (
          <div className="drive-drop" aria-hidden data-testid="drive-drop">
            <span className="drive-btn is-primary">
              <DriveIcon name="up" />
              {dropToFolder(hereName)}
            </span>
          </div>
        )}

        <DriveUploads root={root} held={uploads} snoozed={snoozed} onAnswer={(job) => setSnoozed((prev) => new Set([...prev].filter((id) => id !== job.id)))} />
      </div>

      {panelItem && (
        <aside className="drive-panel" aria-label={DETAILS_LABEL}>
          <DriveDetails
            key={panelItem.file.id}
            root={root}
            file={panelItem.file}
            meId={meId}
            inGrid
            onViewVersion={(version) => openViewer(panelItem.file, version)}
            onChanged={(file) => panelChanged(file, panelItem.file)}
            onDeleted={fileDeleted}
          />
        </aside>
      )}
      {chosen.length > 1 && (
        <aside className="drive-panel is-several" aria-label={DETAILS_LABEL}>
          <strong>{selectedWords(chosen.length)}</strong>
          <button type="button" className="drive-btn is-danger" onClick={() => void removeItems(chosen)}>
            <DriveIcon name="trash" />
            {DELETE}
          </button>
        </aside>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} groups={menu.groups} onClose={() => setMenu(null)} />}

      {naming?.kind === "new" && (
        <NameDialog title={NEW_FOLDER_TITLE} initial={NEW_FOLDER_NAME} button={CREATE} onCancel={() => setNaming(null)} onCommit={newFolder} />
      )}
      {naming?.kind === "rename" && (
        <NameDialog
          title={renameTitle(naming.item.name)}
          initial={naming.item.name}
          button={RENAME}
          isFile={naming.item.type === "file"}
          onCancel={() => setNaming(null)}
          onCommit={(name) => rename(naming.item, name)}
        />
      )}

      {several && !viewing && (
        <SeveralQuestion
          names={several.clashes.map((c) => c.source.name)}
          all={several.all}
          onSkip={(forAll) => answerSeveral(null, forAll)}
          onKeepBoth={(forAll) => answerSeveral(keepBoth, forAll)}
          onReplace={(forAll) => answerSeveral(replace, forAll)}
        />
      )}
      {!several && clashes.length > 0 && !viewing && (
        <ExistsQuestion
          key={`${clashes.length}:${clashes[0].source.name}`}
          name={clashes[0].source.name}
          onCancel={() => answerClash(null)}
          onKeepBoth={() => answerClash(keepBoth)}
          onReplace={() => answerClash(replace)}
        />
      )}

      {/* What an upload stopped at. Never over the viewer, whose Esc is its own. */}
      {asking && !viewing && !several && clashes.length === 0 && !refusal && replaceAsks.length === 0 && (
        <>
          {asking.question?.code === "exists" && (
            <ExistsQuestion
              key={asking.id}
              name={asking.name}
              onCancel={() => answerJob(asking, null)}
              onKeepBoth={() => answerJob(asking, { keepBoth: true })}
              onReplace={() => (askFile ? beforeReplace(askFile, () => answerJob(asking, { file: askFile.id }), asking.id) : answerJob(asking, {}))}
            />
          )}
          {asking.question?.code === "deleted" && (
            <DeletedQuestion
              key={asking.id}
              who={askFile?.deletedBy ? names.name(askFile.deletedBy) : ""}
              name={askFile?.name ?? asking.name}
              at={askFile?.deletedAt ?? Date.now()}
              onCancel={() => answerJob(asking, null)}
              onRestore={() => answerJob(asking, { restore: true })}
            />
          )}
          {asking.question?.code === "unseen" && askFile && askCurrent && (
            <UnseenQuestion
              key={asking.id}
              root={root}
              file={askFile}
              current={askCurrent}
              who={names.plain(askCurrent.by)}
              job={asking}
              onOpen={() => setViewing({ files: [askFile], index: 0 })}
              onCancel={() => answerJob(asking, null)}
              onKeepBoth={() => answerJob(asking, { keepBoth: true })}
              onNewest={() => answerJob(asking, { ifRev: askCurrent.version })}
            />
          )}
          {asking.question?.code === "too_large" && (
            <DriveQuestion
              key={asking.id}
              title={tooLargeTitle(asking.name)}
              lines={[asking.question.error]}
              testid="drive-q-too-large"
              actions={[{ label: OK, kind: "primary", run: () => answerJob(asking, null) }]}
            />
          )}
          {asking.question?.code === "full" && (
            <DriveQuestion
              key={asking.id}
              title={FULL_TITLE}
              lines={[asking.question.error]}
              testid="drive-q-full"
              onDismiss={() => setSnoozed((prev) => new Set(prev).add(asking.id))}
              actions={[
                {
                  label: SHOW_DELETED,
                  run: () => {
                    setSnoozed((prev) => new Set(prev).add(asking.id));
                    driveStore.go({ at: "deleted" });
                  },
                },
                { label: OK, kind: "primary", run: () => setSnoozed((prev) => new Set(prev).add(asking.id)) },
              ]}
            />
          )}
        </>
      )}

      {refusal && (
        <DriveQuestion
          title={refusal.title}
          lines={[refusal.body]}
          testid="drive-refusal"
          onDismiss={() => setRefusal(null)}
          actions={[
            ...(refusal.deleted
              ? [
                  {
                    label: SHOW_DELETED,
                    run: () => {
                      setRefusal(null);
                      driveStore.go({ at: "deleted" });
                    },
                  },
                ]
              : []),
            { label: OK, kind: "primary" as const, run: () => setRefusal(null) },
          ]}
        />
      )}

      {replaceAsks.length > 0 && (
        <UsedReplaceQuestion
          key={`${replaceAsks.length}:${replaceAsks[0].file.id}`}
          name={replaceAsks[0].file.name}
          uses={replaceAsks[0].uses}
          more={replaceAsks[0].more}
          onCancel={() => setReplaceAsks((prev) => prev.slice(1))}
          onShow={() => {
            const ask = replaceAsks[0];
            // Every replace asked about waits no longer: none goes.
            setReplaceAsks([]);
            if (ask.job) setSnoozed((prev) => new Set(prev).add(ask.job as string));
            setViewing(null);
            driveStore.go(spotOfFile(held, ask.file), ask.file.id);
            driveStore.showUses(ask.file.id);
          }}
          onReplace={() => {
            const ask = replaceAsks[0];
            setReplaceAsks((prev) => prev.slice(1));
            ask.run();
          }}
        />
      )}

      {deleteAsk && (
        <UsedDeleteQuestion
          name={deleteAsk.used[0].name}
          uses={deleteAsk.used[0].uses}
          more={deleteAsk.used[0].more}
          several={deleteAsk.items.length > 1 ? { items: deleteAsk.items.length, names: deleteAsk.used.map((u) => u.name) } : undefined}
          onCancel={() => setDeleteAsk(null)}
          onDelete={async () => {
            const ask = deleteAsk;
            setDeleteAsk(null);
            await removeNow(ask.items);
          }}
        />
      )}

      {linkDeleted && (
        <LinkDeletedQuestion
          name={linkDeleted.file.name}
          who={linkDeleted.file.deletedBy ? names.name(linkDeleted.file.deletedBy) : ""}
          at={linkDeleted.file.deletedAt ?? Date.now()}
          onCancel={() => setLinkDeleted(null)}
          onRestore={restoreLinked}
        />
      )}

      {moveAsk && moveSays && (
        <DriveQuestion
          title={moveSays.title}
          lines={[moveSays.body]}
          testid="drive-q-move"
          actions={[
            { label: CANCEL, kind: "ghost", run: () => setMoveAsk(null) },
            {
              label: moveSays.button,
              kind: "primary",
              run: async () => {
                const ask = moveAsk;
                setMoveAsk(null);
                await moveItems(ask.items, ask.from, ask.to);
              },
            },
          ]}
        />
      )}

      {shareFor && (
        <DriveShareDialog
          root={root}
          workspace={held.workspace}
          names={names}
          target={shareFor}
          onShared={(people) => {
            driveStore.note(noteShared(shareFor.name, people));
            reread({ folders: spot.at === "folder" ? spot.space : undefined });
            void driveStore.refreshPlaces();
          }}
          onStopped={() => {
            reread();
            void driveStore.refreshPlaces();
          }}
          onClose={() => setShareFor(null)}
        />
      )}

      {moving && (
        <div ref={ghost} className="tree-drag-ghost" aria-hidden>
          <DriveIcon name={moving.size === 1 && byKey.get([...moving][0])?.type !== "file" ? "folder" : "file"} />
          <span className="tree-drag-ghost-label">{carriedLabel}</span>
        </div>
      )}

      {viewing && (
        // Over the whole window, by its own doing (DriveViewer.tsx).
        <DriveViewer
          key={viewing.key ?? 0}
          root={root}
          meId={meId}
          files={viewing.files}
          index={viewing.index}
          version={viewing.version}
          comments={viewing.comments}
          page={viewing.page}
          details={viewing.details}
          folderName={viewing.from === "search" ? SEARCH_BACK : hereName}
          onIndex={(index) => setViewing((prev) => (prev ? { ...prev, index, version: undefined, page: undefined } : prev))}
          onClose={closeViewer}
          onChanged={(file) => panelChanged(file, viewing.files.find((f) => f.id === file.id))}
          onDeleted={fileDeleted}
        />
      )}
      {createPortal(notes, document.body)}
    </section>
    </DriveHostContext.Provider>
  );
}
