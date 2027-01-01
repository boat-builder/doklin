// The Drive's words, the same on the Mac, in a browser and on the iPhone
// (docs/drive.md, *Replacing a file*, *What the apps show*, *The
// viewer*): this file ⇄ ios/DoklinKit/Sources/DoklinKit/Models/DriveWords.swift,
// change both. A refusal the worker words is said in the worker's sentence
// (rule 8); these are the app's own: questions, notes, labels. A time is
// said as the app says times; a size as `sizeWords` says it.

/* ---------- The Drive view: places, folders, the panel, uploads, questions ---------- */

import { DELETED_KEPT_MS } from "../cloud-worker/src/layout";
import limitsSource from "../cloud-worker/src/limits.ts?raw";
import type { DriveKind } from "./drive";
import { bytes } from "./usageWords";

/** The worker's one `404`, refused with the code `gone` (engine/src/cloud/
 *  drive.rs `GONE` ⇄ this, change both). */
export const GONE = "That isn't in the Drive any more: it was moved or deleted, or you can no longer open it.";
/** A Drive tab came back to a place that is gone, and shows Library. */
export const PLACE_GONE = "The folder you were in isn't there any more, or you can no longer open it, so here is Library.";

/** A size as the Drive says it: "24 KB", "1.4 GB". */
export const sizeWords = (n: number): string => bytes(n);

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** A time as a sentence of the Drive says it: "just now", "12 minutes ago",
 *  "3 hours ago", "yesterday", "12 days ago". It ends a sentence or follows
 *  a comma, so it never starts with a capital. */
export function timeWords(ms: number, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - ms) / 1000));
  if (secs < 45) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${plural(mins, "minute")} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return `${plural(Math.round(days / 365), "year")} ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A time as a column of the list says it: "Just now", "12 min ago",
 *  "Today", "Yesterday", "Monday", "3 Dec", "3 Dec 2025". */
export function whenWords(ms: number, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - ms) / 1000));
  if (secs < 45) return "Just now";
  if (secs < 3570) return `${Math.round(secs / 60)} min ago`;
  const at = new Date(ms);
  const today = new Date(now);
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (ms >= midnight) return "Today";
  if (ms >= midnight - 86_400_000) return "Yesterday";
  if (ms >= midnight - 6 * 86_400_000) return WEEKDAYS[at.getDay()];
  const day = `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  return at.getFullYear() === today.getFullYear() ? day : `${day} ${at.getFullYear()}`;
}

/** What a few file types are called by name; every other by its kind. */
const TYPE_NAMES: Record<string, string> = {
  pdf: "PDF",
  fig: "Figma file",
  key: "Keynote",
  sketch: "Sketch file",
  psd: "Photoshop file",
  ai: "Illustrator file",
  doc: "Word document",
  docx: "Word document",
  pages: "Pages document",
};
/** Extensions that are not written all in capitals. */
const TYPE_CASE: Record<string, string> = { webp: "WebP", jpg: "JPEG", jpeg: "JPEG" };

/** What a file is, in words: "SVG image", "PDF", "Figma file", "Video". The
 *  kind is the worker's (rule 8); these are only its names. */
export function kindWords(kind: DriveKind, type: string): string {
  const named = TYPE_NAMES[type.toLowerCase()];
  if (named) return named;
  const ext = TYPE_CASE[type.toLowerCase()] ?? type.toUpperCase();
  switch (kind) {
    case "image":
    case "vector":
      return ext ? `${ext} image` : "Image";
    case "pdf":
      return "PDF";
    case "video":
      return "Video";
    case "audio":
      return "Audio";
    case "design":
      return ext ? `${ext} design file` : "Design file";
    case "text":
      return ext ? `${ext} file` : "Document";
    case "sheet":
      return "Spreadsheet";
    case "slides":
      return "Presentation";
    case "archive":
      return ext ? `${ext} archive` : "Archive";
    case "font":
      return "Font";
    default:
      return ext ? `${ext} file` : "File";
  }
}

/** "Maya", "Maya and Arjun", "Maya, Arjun and Lea". */
export function listed(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Maya’s", "Luis’s", and "Yours" for the person reading. */
export const whose = (name: string): string => (name === "You" ? "Yours" : `${name}’s`);

/* The switch and the places. */

export const SWITCH_LABEL = "Documents or Drive";
export const SWITCH_DOCUMENTS = "Documents";
export const SWITCH_DRIVE = "Drive";
export const SHARED_WITH_ME = "Shared with me";
export const RECENTLY_DELETED = "Recently deleted";
/** Rule 7: said in place of asking a route that is not there. */
export const NEEDS_WORKER = "Update this workspace's worker to use the Drive.";
export const DRIVE_LOADING = "Loading…";

/* A folder. */

export const NEW_FOLDER = "New folder";
export const UPLOAD = "Upload";
export const REFRESH = "Refresh";
export const VIEW_LABEL = "View";
export const VIEW_GRID = "Grid";
export const VIEW_LIST = "List";
export const COLUMNS = { name: "Name", tags: "Tags", version: "Version", size: "Size", updated: "Updated", by: "By" };
export const EMPTY_TITLE = "Nothing here yet";
export const EMPTY_LINE = "Drop files anywhere in this window, or choose Upload.";
export const FOLDER_KIND = "Folder";
export const SHARED_MARK = "Shared";
export const UNSEEN_MARK = "New version you haven’t opened";
export const LOADING_MORE = "Loading more…";
export const SHOW_MORE = "Show more";

/** Under a tile's name: "v5 · 24 KB". */
export const fileMeta = (version: number, size: number): string => `v${version} · ${sizeWords(size)}`;
/** A list row's Version: "v5". */
export const versionMark = (version: number): string => `v${version}`;
/** Under a shared folder's name: "Shared with 2". */
export const sharedWith = (people: number): string => `Shared with ${people}`;
/** A tile whose file is on its way: "Uploading · 62%". */
export const uploadingMeta = (fraction: number): string => `Uploading · ${Math.round(fraction * 100)}%`;
export const itemsWords = (n: number): string => plural(n, "item");

/* The panel. */

export const OPEN = "Open";
export const SHARE = "Share…";
export const DELETE = "Delete";
export const RENAME = "Rename";
export const DOWNLOAD = "Download";
export const MOVE_TO = "Move to";
export const VERSIONS = "Versions";
export const VERSIONS_DROP = "Drop a file here for a new one";
export const CURRENT = "Current";
export const MAKE_CURRENT = "Make current";
export const DOWNLOAD_VERSION = "Download this version";
export const WHERE = "Where";
export const ACCESS = "Access";
export const SHA256 = "SHA-256";
export const SHA_COPY = "Copy the whole SHA-256";
export const COPIED = "Copied";
export const DETAILS_LABEL = "File details";
export const MORE_VERSIONS = "Show older versions";
export const selectedWords = (n: number): string => `${n} selected`;

/** "SVG image · 24 KB". */
export const kindLine = (kind: DriveKind, type: string, size: number): string =>
  `${kindWords(kind, type)} · ${sizeWords(size)}`;

/** The dot's sentence. `who` is a name, never "You". */
export const unseenLine = (who: string, version: number, at: number): string =>
  `${who} uploaded version ${version} ${timeWords(at)}. You haven’t opened it.`;

/** A version's row: "Maya · 12 min ago", and "from version 3" when Make
 *  current took it from one. */
export const versionLine = (who: string, at: number): string => `${who} · ${whenWords(at)}`;
export const versionFrom = (madeFrom: number): string => `from version ${madeFrom}`;
export const versionLabel = (version: number): string => `Version ${version}`;

/** A SHA-256 as the panel shows it: "9f2c…41ab". */
export const shaShort = (sha: string): string => (sha.length > 10 ? `${sha.slice(0, 4)}…${sha.slice(-4)}` : sha);

/** Who can open what is in a section. `others` are its people's names
 *  besides the reader. */
export const accessEveryone = (workspace: string): string => `Everyone in ${workspace}`;
export const ACCESS_ONLY_YOU = "Only you";
export const accessPeople = (others: string[]): string => (others.length === 0 ? ACCESS_ONLY_YOU : `You and ${listed(others)}`);

/* Dropping files. */

export const dropToFolder = (folder: string): string => `Drop to upload to ${folder}`;
export const dropToVersion = (next: number): string => `Drop to add version ${next}`;
export const FOLDERS_NOT_TAKEN = "The Drive takes files, not folders.";
export const ONE_FILE_A_VERSION = "A new version is one file: drop one at a time.";

/* The questions (*Replacing a file*). */

export const CANCEL = "Cancel";
export const OK = "OK";
export const KEEP_BOTH = "Keep both";
export const REPLACE = "Replace";
export const SKIP_THESE = "Skip these";

export const existsTitle = (name: string): string => `A file named ${name} is already here.`;
export const EXISTS_BODY = "Replacing adds yours as its newest version. Every version is kept.";
export const severalTitle = (taken: number, all: number): string => `${taken} of these ${all} files are already here.`;
/** "logo.svg, palette.webp and hero-loop.mp4. The other 5 are uploading." */
export const severalBody = (names: string[], others: number): string =>
  `${listed(names)}.${others > 0 ? ` The other ${others === 1 ? "one is" : `${others} are`} uploading.` : ""}`;
export const doForAll = (n: number): string => `Do this for all ${n}`;

export const deletedTitle = (who: string, name: string, at: number): string => `${who} deleted ${name} ${timeWords(at)}.`;
export const DELETED_BODY = "Your upload can bring it back, with yours as its newest version.";
export const RESTORE_WITH_YOURS = "Restore it with your version";

export const unseenTitle = (who: string, name: string): string => `${who} uploaded a newer ${name}`;
export const unseenBody = (version: number, at: number): string =>
  `Version ${version}, ${timeWords(at)}. You haven’t opened it.`;
/** "Maya’s, version 5". */
export const theirsLabel = (who: string, version: number): string => `${whose(who)}, version ${version}`;
export const YOURS = "Yours";
/** "24 KB · 12 minutes ago". */
export const theirsMeta = (size: number, at: number): string => `${sizeWords(size)} · ${timeWords(at)}`;
/** "26 KB · from your Mac". */
export const yoursMeta = (size: number, device: string): string =>
  `${sizeWords(size)} · from ${device === "browser" ? "this browser" : `your ${device}`}`;
export const MAKE_YOURS_NEWEST = "Make yours the newest";
export const unseenFooter = (who: string): string => `${whose(who)} version stays in the file’s history either way.`;

export const tooLargeTitle = (name: string): string => `${name} is too large`;
export const FULL_TITLE = "The Drive is full";
export const SHOW_DELETED = "Show Recently deleted";
export const sharedTitle = (folder: string): string => `${folder} holds something shared`;
export const SHARED_BODY = "Stop sharing it or move it out first.";

/* Names: a new folder, a rename. */

export const NEW_FOLDER_TITLE = "New folder";
export const NEW_FOLDER_NAME = "Untitled folder";
export const CREATE = "Create";
export const renameTitle = (name: string): string => `Rename ${name}`;
export const NAME_LABEL = "Name";

/* Moving to another section (*Moving, deleting, restoring*). */

/** "Move Partner kit to Library?" */
export const moveTitle = (what: string, to: string): string => `Move ${what} to ${to}?`;
export const moveButton = (to: string): string => `Move to ${to}`;
/** Who will see it there. `what` is how the moved thing is called after
 *  "see": "it" for a file, "everything in it" for a folder, "them" for
 *  several. */
export const moveToEveryone = (workspace: string, what: string): string => `Everyone in ${workspace} will see ${what}.`;
export const moveToOnlyYou = (what: string): string => `Only you will see ${what}.`;
/** A private library's people: their names, or "The 4 people in Growth team". */
export const moveToPeople = (others: string[], place: string, what: string): string =>
  others.length === 0
    ? moveToOnlyYou(what)
    : others.length <= 3
      ? `You and ${listed(others)} will see ${what}.`
      : `The ${others.length + 1} people in ${place} will see ${what}.`;
/** Who does today: "Today only you, Maya and Arjun can." */
export const TODAY_EVERYONE = (workspace: string): string => `Today everyone in ${workspace} can.`;
export const TODAY_ONLY_YOU = "Today only you can.";
export const todayPeople = (others: string[], place: string): string =>
  others.length === 0
    ? TODAY_ONLY_YOU
    : others.length <= 3
      ? `Today only you and ${listed(others)} can.`
      : `Today only the ${others.length + 1} people in ${place} can.`;

/* Uploads: the tray. */

export const uploadingCount = (nth: number, of: number): string => `Uploading ${nth} of ${of}`;
export const UPLOADS_PAUSED = "Uploads paused";
export const UPLOADS_STOPPED = "Uploads need you";
export const HIDE_UPLOADS = "Hide uploads";
export const SHOW_UPLOADS = "Show uploads";
export const PAUSE = "Pause";
export const RESUME = "Resume";
export const CANCEL_UPLOAD = "Cancel upload";
export const TRY_AGAIN = "Try again";
export const ANSWER = "Answer";
export const WAITING = "Waiting";
export const PAUSED = "Paused";
export const NEEDS_ANSWER = "Waiting for your answer";
export const STALLED_OFFLINE = "Waiting for the connection.";
export const STALLED_BULK = "Waiting until 00:00 UTC: today’s requests are used up.";

/** How long is left, from seconds: "45 s left", "2 min left", "1 h 20 min left". */
export function leftWords(secs: number): string {
  if (secs < 60) return `${Math.max(1, Math.round(secs))} s left`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min left`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest === 0 ? `${hours} h left` : `${hours} h ${rest} min left`;
}

/** "870 MB of 1.4 GB · 2 min left"; without a rate yet, "870 MB of 1.4 GB". */
export const progressLine = (sent: number, size: number, secsLeft: number | null): string =>
  `${sizeWords(sent)} of ${sizeWords(size)}${secsLeft === null ? "" : ` · ${leftWords(secsLeft)}`}`;

/** The tray's last line. A Mac's uploads are the engine's and outlive the
 *  window; a browser's are the tab's. */
export function uploadsFooter(waiting: number, device: string): string {
  const first = waiting > 0 ? `${waiting} waiting. ` : "";
  return device === "browser"
    ? `${first}Keep this tab open until they finish: uploads stop when it closes.`
    : `${first}Uploads carry on if you close this window, and pick up where they stopped.`;
}

/* Notes. */

export const SHOW_VERSIONS = "Show versions";
export const UNDO = "Undo";
export const DISMISS = "Dismiss";
export const noteSameVersion = (name: string): string => `${name} is already this version.`;
/** "logo.svg updated to version 5", and moved meanwhile ", in Brand/2026." */
export const noteUpdated = (name: string, version: number, movedTo?: string): string =>
  `${name} updated to version ${version}${movedTo ? `, in ${movedTo}.` : ""}`;
export const noteKeptBoth = (name: string): string => `Saved as ${name}.`;
export const noteDeleted = (name: string): string => `${name} moved to Recently deleted.`;
export const noteDeletedSeveral = (n: number): string => `${itemsWords(n)} moved to Recently deleted.`;
export const noteRestored = (name: string, where: string): string => `${name} restored to ${where}.`;
export const noteRestoredRest = (name: string, folder: string): string =>
  `Restored ${name}. The rest of ${folder} stays in Recently deleted.`;
export const noteShared = (name: string, people: string[]): string => `Shared ${name} with ${listed(people)}.`;

/* Recently deleted. */

const KEPT_DAYS = Math.round(DELETED_KEPT_MS / 86_400_000);

export const DELETED_HEAD = `Deleted files stay here for ${KEPT_DAYS} days and still count toward the Drive’s limit. A folder comes back with everything it took.`;
export const DELETED_EMPTY = "Nothing was deleted lately.";
export const RESTORE = "Restore";
/** "Maya, 5 minutes ago". */
export const deletedBy = (who: string, at: number): string => `${who}, ${timeWords(at)}`;
/** Days until a deleted thing leaves for good. */
export const daysLeft = (deletedAt: number, now = Date.now()): number =>
  Math.max(0, Math.ceil((deletedAt + DELETED_KEPT_MS - now) / 86_400_000));
export const daysLeftWords = (days: number): string => `${plural(days, "day")} left`;
/** At how few days the line takes the warning colour. */
export const DAYS_LEFT_WARN = 3;

/* Shared with me, and sharing (*Sharing a folder or a file*). */

export const SHARED_HEAD = "Folders and files other people shared with you. They stay where their owner keeps them.";
export const sharedBy = (who: string): string => `${who} shared it`;
export const shareTitle = (name: string): string => `Share ${name}`;
export const SHARE_HINT =
  "It stays where it is. The people you pick find it under Shared with me in their Drive, and can open it, add versions and share it with others.";
export const SHARE_WITH = "Share with";
export const SHARE_NOBODY = (workspace: string): string =>
  `Nobody else is in ${workspace} yet. Invite somebody from People, then share this with them.`;
export const SHARE_EVERYONE_ON = "Everyone who could be picked can open it already.";
export const SHARE_OWNER_YOU = "you · owner";
export const SHARE_OWNER = "owner";
export const SHARE_YOU = "you";
export const SHARE_NEW = "new";
export const SHARE_BUTTON = "Share";
export const SHARING = "Sharing…";
export const STOP_SHARING = "Stop sharing";
export const stopTitle = (name: string, who: string): string => `Stop sharing ${name} with ${who}?`;
export const STOP_BODY = "It leaves their Shared with me. Versions they uploaded stay in each file’s history.";

/* ---------- The viewer ---------- */
// What the viewer says (docs/drive.md, *The viewer*). `mac` is whether
// this device can hand a file to the app made for it (*Open*): a browser
// cannot, and says so in other words.

/* The bar. */

export const backTo = (folder: string): string => `Back to ${folder}`;
/** "1 of 8": which file of its folder. */
export const positionWords = (nth: number, of: number): string => `${nth} of ${of}`;
export const SIDE_PANEL = "Side panel";
export const DETAILS = "Details";
export const PREVIOUS_FILE = "Previous file";
export const NEXT_FILE = "Next file";

/* A file arriving, and one that did not. */

const UNITS: Record<string, number> = { GB: 1e9, MB: 1e6, KB: 1e3 };

/** "12 of 48 MB": both in the whole's unit, said once. */
function partOf(done: number, total: number): string {
  const whole = sizeWords(total);
  const per = UNITS[whole.slice(whole.lastIndexOf(" ") + 1)] ?? 1;
  const part = Math.min(done, total) / per;
  return `${part >= 10 || per === 1 ? Math.round(part) : Math.round(part * 10) / 10} of ${whole}`;
}

/** "Loading 12 of 48 MB". */
export function loadingWords(done: number, total: number | null): string {
  if (!total || total <= 0) return done > 0 ? `Loading ${sizeWords(done)}` : "Loading…";
  return `Loading ${partOf(done, total)}`;
}
export const couldntShow = (name: string): string => `Doklin couldn’t show ${name}.`;

/* Versions. */

/** "You’re looking at version 4, from You." `who` is null until the
 *  version's row has been read. */
export const olderNote = (version: number, who: string | null): string =>
  `You’re looking at version ${version}${who ? `, from ${who}` : ""}.`;
export const backToVersion = (version: number): string => `Back to version ${version}`;
/** "logo.svg updated to version 6, a copy of version 4." */
export const noteMadeCurrent = (name: string, version: number, from: number): string =>
  `${name} updated to version ${version}, a copy of version ${from}.`;

/* Download and Open. */

export const noteDownloading = (name: string): string => `Downloading ${name}…`;
export const noteDownloaded = (name: string): string => `${name} downloaded.`;
export const noteOpening = (name: string): string => `Opening ${name} in its app.`;

/* Pictures. */

export const ZOOM = "Zoom";
export const ZOOM_IN = "Zoom in";
export const ZOOM_OUT = "Zoom out";
export const FIT = "Fit";
export const ACTUAL_SIZE = "Actual size";
/** "82%". */
export const zoomWords = (scale: number): string => `${Math.round(scale * 100)}%`;
/** A picture's size in pixels: "2400 × 1350". */
export const pixelsWords = (w: number, h: number): string => `${Math.round(w)} × ${Math.round(h)}`;
/** What a see-through picture is shown on. */
export const BACKDROPS = { checks: "Checks", light: "Light", dark: "Dark" };
export const backdropWords = (name: string): string => `Backdrop: ${name}`;
export const previewNote = (name: string): string => `This is a preview. Download ${name} for the full picture.`;

/* A PDF. */

export const PAGES = "Pages";
export const PAGES_AND_ZOOM = "Pages and zoom";
export const TOGGLE_PAGES = "Show or hide the pages";
export const PREVIOUS_PAGE = "Previous page";
export const NEXT_PAGE = "Next page";
export const pageLabel = (page: number): string => `Page ${page}`;
/** "Page 3 of 24". */
export const pageOf = (page: number, of: number): string => `Page ${page} of ${of}`;
export const FIND_IN_PDF = "Find in this PDF";
export const FIND = "Find";
export const FIND_NONE = "Not found";
export const FIND_PREVIOUS = "Previous match";
export const FIND_NEXT = "Next match";
export const FIND_CLOSE = "Close find";
/** "3 of 17": which match of how many. */
export const findCount = (nth: number, of: number): string => `${nth} of ${of}`;

/* A video. */

export const PLAY = "Play";
export const PLAY_OR_PAUSE = "Play or pause";
export const POSITION = "Position";
export const MUTE = "Mute";
export const UNMUTE = "Unmute";
export const VOLUME = "Volume";
export const SPEED = "Speed";
export const LOOP = "Loop";
export const FULL_SCREEN = "Full screen";
export const LEAVE_FULL_SCREEN = "Leave full screen";
/** "1.5×". */
export const speedWords = (speed: number): string => `${speed}×`;

/** A length of a video: "0:07", "1:02:45". */
export function clockWords(secs: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(secs) ? secs : 0));
  const two = (n: number): string => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/* What the viewer cannot show. */

/** A kind of file as many of it: "Figma files", "MKV videos", "ZIP
 *  archives". The one of it is `kindWords`. */
export function kindsWords(kind: DriveKind, type: string): string {
  const one = kindWords(kind, type);
  // With no extension the kind's name stands alone, inside a sentence.
  if (!type) return one === "File" ? "this kind of file" : `${one.toLowerCase()}${/(file|image|archive|document)$/i.test(one) ? "s" : " files"}`;
  if (/ (file|image|archive|document)$/.test(one)) return `${one}s`;
  const ext = type.toUpperCase();
  const some = (what: string): string => (ext ? `${ext} ${what}` : what);
  switch (one) {
    case "Video":
      return some("videos");
    case "Audio":
      return some("audio files");
    case "Spreadsheet":
      return some("spreadsheets");
    case "Presentation":
      return some("presentations");
    case "Font":
      return some("fonts");
    default:
      // "PDF files", "Keynote files".
      return `${one} files`;
  }
}

const orDownload = (mac: boolean, web: string): string => (mac ? "Open it in its app, or download it." : web);

/** "Doklin can’t show Figma files. Open it in its app, or download it." */
export const cantShow = (kind: DriveKind, type: string, mac: boolean): string =>
  `Doklin can’t show ${kindsWords(kind, type)}. ${orDownload(mac, "Download it to open it.")}`;
/** A video the player refused, or (`sound`) an audio file. */
export const cantPlay = (name: string, mac: boolean, sound = false): string =>
  `This ${mac ? "Mac" : "browser"} can’t play ${name}. ${orDownload(mac, sound ? "Download it to listen to it." : "Download it to watch it.")}`;
/** A PDF that asks for a password. */
export const cantUnlock = (name: string, mac: boolean): string =>
  `${name} is locked with a password, so Doklin can’t show it. ${orDownload(mac, "Download it to open it.")}`;
/** A file that is not what its name says, or is damaged. */
export const cantRead = (name: string, mac: boolean): string =>
  `Doklin can’t read ${name}. It may be damaged. ${orDownload(mac, "Download it to open it.")}`;
/** A picture with no preview to show. */
export const cantPreview = (name: string, mac: boolean): string =>
  `There is no preview of ${name} yet. ${orDownload(mac, "Download it to open it.")}`;

/* ---------- Links ---------- */
// What the Drive says of links (docs/drive.md, *Links*): Copy link,
// Used in, the questions before replacing or deleting a file documents use,
// and a Drive link in a note: its chip and its card.

export const COPY_LINK = "Copy link";
export const NOTE_LINK_COPIED = "Link copied. Paste it into a note.";
/** What an agent's `doklin drive` takes: "drive:Library/Brand/logo.svg". */
export const COPY_PATH = "Copy path";
/** The path whole, as it was copied. */
export const notePathCopied = (path: string): string => `Path copied: ${path}`;
/** A version's own link, in Details and the Versions menu: "Copy a link to version 4". */
export const copyVersionLink = (version: number): string => `Copy a link to version ${version}`;
export const USED_IN = "Used in";
export const USED_IN_NONE = "No document links to this file.";
/** Under the documents listed, when there are more than the answer names. */
export const USED_IN_MORE = "More documents link to it than are listed here.";
/** "4 documents", "1 document"; with more than were counted, "more than 20 documents". */
export const documentsWords = (n: number, more = false): string =>
  more ? `more than ${plural(n, "document")}` : plural(n, "document");

/** Before a replace of a file documents use. */
export const usedReplaceTitle = (name: string, n: number, more = false): string =>
  `${name} is used in ${documentsWords(n, more)}.`;
export const USED_REPLACE_BODY = "They will show your version from now on. Links pinned to a version keep theirs.";
export const SHOW_DOCUMENTS = "Show the documents";
/** Before a delete of a file documents use. */
export const usedDeleteTitle = (name: string): string => `Delete ${name}?`;
export const usedDeleteWarning = (name: string, n: number, more = false): string =>
  `${name} is used in ${documentsWords(n, more)}. Their links will say it was deleted.`;
export const USED_DELETE_BODY = `It stays in Recently deleted for ${KEPT_DAYS} days.`;
/** Several things deleted at once, some of them files documents use: the
 *  Mac's and the browser's, where more than one can be selected. */
export const usedDeleteSeveralTitle = (n: number): string => `Delete ${itemsWords(n)}?`;
export const usedDeleteSeveralWarning = (names: string[]): string =>
  names.length === 1
    ? `${names[0]} is used in documents. Their links will say it was deleted.`
    : `${listed(names)} are used in documents. Their links will say they were deleted.`;
export const USED_DELETE_SEVERAL_BODY = `They stay in Recently deleted for ${KEPT_DAYS} days.`;

/** A pinned link's chip, after the file's name: "v1". */
export const pinnedMark = (version: number): string => versionMark(version);
/** A link's card: "Version 5 · Library / Brand". */
export const linkCardLine = (version: number, place: string): string => `${versionLabel(version)} · ${place}`;
export const SHOW_IN_DRIVE = "Show in Drive";
export const NEWER_EXISTS = "A newer version exists.";
/** A link whose file is not there for this person: deleted for good, in a
 *  section they cannot open, or never there. One answer for all three. */
export const LINK_CANT_OPEN = "This file can’t be opened. It was deleted, or it isn’t shared with you.";
/** The same sentence where it stands as a question's title and the line
 *  under it (the Mac and the browser): cut after its first sentence. */
const CANT_OPEN_CUT = LINK_CANT_OPEN.indexOf(". ") + 1;
export const LINK_CANT_OPEN_TITLE = LINK_CANT_OPEN.slice(0, CANT_OPEN_CUT);
export const LINK_CANT_OPEN_BODY = LINK_CANT_OPEN.slice(CANT_OPEN_CUT + 1);
/** A link whose file is in Recently deleted: "logo.svg was deleted", under
 *  it who and when, with Restore. */
export const linkDeletedTitle = (name: string): string => `${name} was deleted`;
export const linkDeletedBody = (who: string, at: number, now = Date.now()): string =>
  `${who} deleted it ${timeWords(at, now)}. It is in Recently deleted.`;
/** A pinned link whose version is not in the file's history. */
export const linkNoVersion = (name: string, version: number): string => `${name} has no version ${version}.`;
/** A file dragged from the Drive over a note: "Drop to link logo.svg". The
 *  Mac's and the browser's. */
export const dropToLink = (name: string): string => `Drop to link ${name}`;

/* ---------- Files in notes ---------- */
// What a Drive file put into a note says (docs/drive.md, *Files in
// notes*): the block's hover bar, the file card, its states, an upload into
// a note, and the picker. The picker's keys are the Mac's and the browser's.

/** The hover bar's switch between a link and a block. */
export const EMBED_SHOW_AS = "Show as";
export const EMBED_LINK = "Link";
export const EMBED_PREVIEW = "Preview";
/** The block of a file with no preview. */
export const EMBED_CARD = "Card";
export const OPEN_IN_VIEWER = "Open in viewer";
export const RESIZE = "Resize";
/** The hover bar of a block: "v5 · Library / Brand". */
export const embedPlaceLine = (version: number, place: string): string =>
  place === "" ? versionMark(version) : `${versionMark(version)} · ${place}`;
/** The hover bar of a block whose newest version the reader has not
 *  opened: "Maya uploaded version 6". `who` is a name, never "You". */
export const embedUploaded = (who: string, version: number): string => `${who} uploaded version ${version}`;
/** The hover bar of a pinned block whose file has moved on. */
export const embedPinnedNewer = (version: number): string => `${versionMark(version)} · ${NEWER_EXISTS}`;

/** When a file card says its file was last changed, after a comma: "just
 *  now", "12 min ago", "2 h ago", "yesterday", "Monday", "3 Dec". */
export function cardWhen(ms: number, now = Date.now()): string {
  const said = whenWords(ms, now);
  if (said === "Just now") return "just now";
  if (said === "Today") return `${Math.max(1, Math.round((now - ms) / 3_600_000))} h ago`;
  return said === "Yesterday" ? "yesterday" : said;
}
/** A file card's line: "Figma file · 24 MB · v5 · Maya, 2 h ago". */
export const cardLine = (kind: DriveKind, type: string, size: number, version: number, who: string, at: number, now = Date.now()): string =>
  `${kindLine(kind, type, size)} · ${versionMark(version)} · ${who}, ${cardWhen(at, now)}`;
/** A block whose file could not be read, with nothing of it kept. */
export const OFFLINE = "Offline";
/** A block whose file is in Recently deleted, beside Restore. */
export const embedDeleted = (who: string, at: number, now = Date.now()): string => `${who} deleted this file ${timeWords(at, now)}`;
export const downloadName = (name: string): string => `Download ${name}`;
export const playName = (name: string): string => `Play ${name}`;
export const playOrPauseName = (name: string): string => `Play or pause ${name}`;
/** A PDF block's page, for a screen reader: "Page 3 of brand.pdf". */
export const pageOfName = (page: number, name: string): string => `Page ${page} of ${name}`;

/** A file put into a note while it uploads: "Uploading 12 of 48 MB". */
export const uploadingWords = (sent: number, size: number): string =>
  size > 0 ? `Uploading ${partOf(sent, size)}` : "Uploading…";
export const pausedWords = (sent: number, size: number): string => (size > 0 ? `Paused at ${partOf(sent, size)}` : PAUSED);
export const WAITING_TO_UPLOAD = "Waiting to upload";
/** A note with no Drive to put a dropped file in. */
export const NOTE_HAS_NO_DRIVE = "A file can’t be uploaded from this note: where it is has no Drive.";
/** What was dropped on a note held no file. */
export const NOTE_TAKES_FILES = "A note takes files, not folders.";
/** A file carried over a note, from the Drive or from another app: "Drop
 *  to add logo.svg" on an empty line (inside a sentence it is `dropToLink`). */
export const dropToEmbed = (name: string): string => `Drop to add ${name}`;

/** The picker, and the slash menu's entry that opens it. */
export const PICKER_TITLE = "Image, video or file";
/** What else the slash menu finds the picker by. */
export const PICKER_ALSO = ["pdf", "drive"];
export const PICKER_RECENT = "Recent";
export const PICKER_BROWSE = "Browse";
/** The picker's search box, and what it says when nothing matches. */
export const PICKER_SEARCH = "Search the Drive";
export const PICKER_NO_MATCH = "No file matches.";
export const SEARCHING = "Searching…";
export const INSERT_AS_LINK = "Insert as link";
export const PICKER_EMPTY = "Nothing here yet.";
export const PICKER_NO_DRIVE = "This workspace has no Drive yet.";
export const UPLOAD_A_FILE = "Upload a file";
export const DROP_FILES_OR = "Drop files here, or";
export const CHOOSE_FILES = "choose files…";
export const UPLOAD_HINT = "A picture, a video, a PDF or any other file. Each one becomes a block in the note.";
export const UPLOADS_TO = "Uploads to";
export const UPLOADS_TO_NOTE = "The Drive folder that matches this note’s folder.";
export const CHANGE = "Change";
export const UPLOAD_TO = "Upload to";
export const THIS_NOTES_FOLDER = "This note’s folder";
/** The foot of the picker's two halves; `open` is the key that opens it. */
export const pickerFootDrive = (open: string, alt: string): string =>
  `↑↓ to move · Enter to insert · ${alt} Enter as link · ${open} opens this anywhere`;
export const pickerFootUpload = (paste: string, open: string): string =>
  `${paste} pastes a file or a screenshot · ${open} opens this anywhere`;

/* ---------- Comments ---------- */
// What the Drive says of comments on a file (docs/drive.md, *Comments*): the viewer's Comments panel, the iPhone's Comments sheet.

export const COMMENTS = "Comments";
/** The composer, fixed at the panel's bottom. */
export const COMMENT_PLACEHOLDER = "Comment, or @ to mention";
/** A thread begun on an older version than the file's current one: "on version 4". */
export const onVersion = (version: number): string => `on version ${version}`;
/** Above the list, the threads resolved and left out of it: "1 resolved", "3 resolved". */
export const resolvedCount = (n: number): string => `${n} resolved`;
export const SHOW_RESOLVED = "Show resolved";
export const HIDE_RESOLVED = "Hide resolved";
export const REPLY = "Reply";
export const RESOLVE = "Resolve";
export const REOPEN = "Reopen";
export const DELETE_THREAD = "Delete thread";
/** Before a thread is deleted. */
export const DELETE_THREAD_TITLE = "Delete this thread?";
export const DELETE_THREAD_BODY = "It and its replies are removed for everyone who can open the file.";
export const NO_COMMENTS = "No comments yet.";
/** The panel while its threads are read. */
export const COMMENTS_READING = "Reading comments…";

/* The panel beside the viewer (src/DriveComments.tsx). The iPhone's sheet
   says these too: `commentsOpen`, `NO_COMMENTS_HINT`, `ALL_RESOLVED`,
   `resolvedBy`, `THREAD_MENU`, `COMMENT_SEND`, `mentionsTold`, `notMention`
   (DoklinKit Models/DriveComments.swift: change both). The rest are the
   Mac's and the browser's own. */

/** The composer of a reply, in its thread's card. */
export const REPLY_PLACEHOLDER = "Reply, or @ to mention";
/** The composer's button for a new thread. */
export const COMMENT_SEND = "Comment";
/** What the button says of the keys that press it. */
export const sendHint = (label: string, mac: boolean): string => `${label} (${mac ? "⌘" : "Ctrl "}Enter)`;
/** The Comments switch for someone who cannot see its count: "Comments, 2 open". */
export const commentsOpen = (n: number): string => (n > 0 ? `${COMMENTS}, ${n} open` : COMMENTS);
/** Under "No comments yet." */
export const NO_COMMENTS_HINT = "Say what you think of this file below. @ and a name tells that person.";
/** Nothing open, some resolved. */
export const ALL_RESOLVED = "Every thread here is resolved.";
/** A resolved thread's line: "Resolved by Maya", "Resolved by you". */
export const resolvedBy = (name: string): string => `Resolved by ${name === "You" ? "you" : name}`;
/** A thread's menu. */
export const THREAD_MENU = "More";
/** The "on version 4" of a thread shows that version: what it says it does. */
export const showVersion = (version: number): string => `Show version ${version}`;

/** After a comment is written, whom it told (the worker's `newMentions`):
 *  "Maya is told." */
export const mentionsTold = (names: string[]): string => `${listed(names)} ${names.length === 1 ? "is" : "are"} told.`;
/** And a name that mentions nobody, with the worker's own sentence of why
 *  (`notMentions`): "@Sam is not a mention: 2 people here are called Sam, …". */
export const notMention = (name: string, why: string): string =>
  why === "" ? `@${name} is not a mention.` : `@${name} is not a mention: ${why}`;
/** Somebody picked in the `@` list who cannot open the file. */
export const cantOpenFile = (name: string): string => `${name} can't open this file, so the mention won't reach them.`;

/* ---------- Tags, descriptions and search ----------
   What the Drive says of a file's description and tags, of the filter bar
   under a folder's header and of the workspace's search (docs/drive.md,
   *Tags, descriptions and search*, *What the apps show*). A tag's chips,
   menus and dialogs say the documents' own words (TagsRow.tsx,
   TagDialogs.tsx); these are the Drive's.

   CHANGE BOTH: every word of this block is the iPhone's too
   (ios/DoklinKit/Sources/DoklinKit/Models/DriveWords.swift), down to the
   line that ends it. `SEARCH_OFFLINE` is the engine's as well
   (engine/src/cloud/drive.rs): change all three. */

/** The longest description, in characters: the worker's, parsed from its
 *  one source (`DRIVE_DESC_MAX`, cloud-worker/src/limits.ts). */
export const DESC_MAX = Number(/DRIVE_DESC_MAX = ([\d_]+)/.exec(limitsSource)?.[1].replace(/_/g, ""));

/* A file's description. */

export const ADD_DESCRIPTION = "Add a description";
export const EDIT_DESCRIPTION = "Edit the description";
/** Over the box a description is written in. */
export const DESCRIPTION_LABEL = "What this file is, for people, agents and search";
export const SAVE = "Save";
/** Under the box: "86 of 1,000". */
export const descriptionCount = (chars: number): string => `${count(chars)} of ${count(DESC_MAX)}`;

/* A file's tags, and its Info. */

export const TAGS = "Tags";
export const CREATED = "Created";
export const EDITED = "Edited";
/** Under Created's time: "by you", "by Maya". */
export const factBy = (who: string): string => `by ${who === "You" ? "you" : who}`;
/** Under Edited's: "by Maya · version 5". */
export const factByVersion = (who: string, version: number): string => `${factBy(who)} · version ${version}`;
/** Somebody put in a person tag of a file: "Maya Chen is told once." */
export const toldOnce = (names: string[]): string => `${listed(names)} ${names.length === 1 ? "is" : "are"} told once.`;
/** In a person tag's menu, beside somebody who cannot open the file. */
export const CANT_OPEN_FILE_HINT = "can't open this file";

/* The filter bar. */

export const FILTER_LABEL = "Filter files";
/** The box's hint, and what it is called: "Filter Brand". */
export const filterHint = (folder: string): string => `Filter ${folder}`;
export const FILTER_TYPE = "Type";
export const FILTER_TAG = "Tag";
export const FILTER_PERSON = "Person";
export const FILTER_EDITED = "Edited";
export const ANY_TYPE = "Any type";
export const ANY_TAGS = "Any tags";
export const ANY_VALUE = "Any value";
export const ANY_DAY = "Any day";
export const ANYONE = "Anyone";
export const ANY_TIME = "Any time";
export const FILTER_ME = "Me";
export const LAST_EDITED_BY = "Last edited by";
export const LAST_EDITED = "Last edited";
export const FILTER_AGENTS = "Agents";
/** A date tag's two spans. */
export const DAY_TODAY_OR_BEFORE = "Today or before";
export const DAY_NEXT_7 = "Next 7 days";
/** When a file was last edited, as the Edited chip offers it. */
export const EDITED_SPANS = { today: "Today", week: "Last 7 days", month: "Last 30 days" };
/** A kind of file as the Type chip lists it. */
export const KIND_NAMES: Record<DriveKind, string> = {
  image: "Images",
  vector: "Vector images",
  pdf: "PDFs",
  video: "Videos",
  audio: "Audio",
  design: "Design files",
  text: "Text files",
  sheet: "Spreadsheets",
  slides: "Presentations",
  archive: "Archives",
  font: "Fonts",
  file: "Other files",
};
/** A chip that filters: "Type: Images", "Status: Final", "Status: any",
 *  "Edited by Maya", "Edited by me", "Edited: last 7 days". */
export const typeChip = (kind: string): string => `${FILTER_TYPE}: ${kind}`;
export const tagChip = (name: string, value: string | null): string => `${name}: ${value ?? "any"}`;
export const personChip = (who: string): string => `Edited by ${who === FILTER_ME ? "me" : who}`;
export const editedChip = (span: string): string => `${FILTER_EDITED}: ${span.toLowerCase()}`;
/** A chip's ×: "Clear Type". */
export const clearFilter = (name: string): string => `Clear ${name}`;
/** "3 files", "1 file"; with more past the page, "100 files and 12 more". */
export const foundCount = (n: number, more = 0): string =>
  more > 0 ? `${filesWords(n)} and ${count(more)} more` : filesWords(n);
export const SCOPE_LABEL = "Where to look";
/** The folder's own half of the switch: "Brand and its folders", and at a
 *  section's top "All of Library". */
export const scopeHere = (name: string, top: boolean): string => (top ? `All of ${name}` : `${name} and its folders`);
export const WHOLE_DRIVE = "The whole Drive";
export const CLEAR_FILTERS = "Clear filters";
export const NO_MATCH = "No file here matches.";
/** Under it: where nothing was found. `folder` null: the whole Drive. */
export const noMatchLine = (folder: string | null): string =>
  folder === null ? "Nothing in the Drive has all of these." : `Nothing in ${folder} or its folders has all of these.`;
export const LOOK_WHOLE_DRIVE = "Look in the whole Drive";
/** A found file's menu: its folder, with it selected. */
export const SHOW_IN_FOLDER = "Show in its folder";

/* The workspace's search. */

export const SEARCH_BACK = "Search";
/** Over the box. */
export const SEARCH_HINT = "Documents and Drive files, by name, words or a tag";
export const SEARCH_WHAT = "What to search";
export const SEARCH_ALL = "All";
export const SEARCH_DOCUMENTS = "Documents";
export const SEARCH_DRIVE = "Drive";
/** "3 documents and 2 Drive files". */
export const searchSummary = (documents: number, files: number): string =>
  `${plural(documents, "document")} and ${count(files)} Drive ${files === 1 ? "file" : "files"}`;
/** A found file's place: "Library / Brand · v5 · 24 KB". */
export const foundPlace = (place: string, version: number, size: number): string => `${place} · ${fileMeta(version, size)}`;
/** And who edited it last: "Edited 12 min ago by Maya", "… by you". */
export const foundEdited = (when: string, who: string): string => `${EDITED} ${when} ${factBy(who)}`;
/** Under the Drive's group, past its page: "12 more Drive files match; a longer search narrows it". */
export const foundMore = (more: number): string =>
  `${count(more)} more Drive ${more === 1 ? "file matches" : "files match"}; a longer search narrows it`;
/** Under the results. */
export const SEARCH_DRIVE_NOTE = "A Drive file is found by its name, its description and its tags. Words inside a file are not read.";
/** Where the domain cannot be reached: documents are searched on the device. */
export const SEARCH_OFFLINE = "Drive files can't be searched offline.";

/* The end of the block the iPhone says too. */

/* ---------- The Cloud window's Drive storage ---------- */

// The Cloud window's Drive storage page, the superadmin's (docs/drive.md,
// *What the apps show*): the Mac's and the browser's. The iPhone's Settings
// has a Drive storage screen of its own (`DriveWords.storageTitle`).

const GB = 1_000_000_000;
const count = (n: number): string => n.toLocaleString("en-US");

/** A stored size as the panel says it: a tenth of a GB is kept at any size
 *  ("42.6 GB", "100 GB"), where `sizeWords` rounds from 10 up. */
export const storedWords = (n: number): string =>
  n >= GB ? `${count(Math.round(n / (GB / 10)) / 10)} GB` : sizeWords(n);

/** The page's name, the iPhone's screen's too (`DriveWords.storageTitle`): change both. */
export const STORAGE_TITLE = "Drive storage";
/** Under the big number: "of 100 GB used". */
export const storageOf = (capBytes: number): string => `of ${storedWords(capBytes)} used`;
export const STATE_CURRENT = "Current versions";
export const STATE_OLDER = "Older versions";
export const STATE_DELETED = "Recently deleted";
/** What the bar is, for someone who cannot see it: "28.1 GB current
 *  versions, 11.3 GB older versions, 3.2 GB recently deleted". */
export const storageBarLabel = (parts: { label: string; bytes: number }[]): string =>
  parts.map((p) => `${storedWords(p.bytes)} ${p.label.toLowerCase()}`).join(", ");
export const STORAGE_KEPT = `Every version is kept. Deleted files leave on their own after ${KEPT_DAYS} days.`;
export const STORAGE_READING = "Reading what the Drive holds…";
/** A worker from before the Drive has none to show. */
export const STORAGE_NEEDS_WORKER = "This domain’s worker is from before the Drive. Update it on the Worker page, and the Drive shows here.";

export const BY_SECTION = "By section";
export const BY_PERSON = "By who uploaded";
/** "1,204 files". */
export const filesWords = (n: number): string => `${count(n)} file${n === 1 ? "" : "s"}`;
export const EVERYONES_MY_FILES = "Everyone’s My files";
export const OTHER_PRIVATE = "Other private libraries";
export const OTHER_PRIVATE_NOTE = "Private libraries you are not in are one line, with no names.";
export const NOBODY_UPLOADED = "Nothing is uploaded yet.";

export const LIMITS_TITLE = "Limits";
export const LIMIT_CAP = "The Drive holds up to";
export const LIMIT_CAP_HINT = "At least 1 GB. Below what is stored, uploads stop until it is under.";
export const LIMIT_MAX_FILE = "The largest file it takes";
export const LIMIT_MAX_FILE_HINT = "Between 50 MB and 500 GB.";
export const LIMIT_UNIT = "GB";
export const SAVE_LIMITS = "Save limits";
export const SAVING_LIMITS = "Saving…";
export const LIMITS_SAVED = "Limits saved.";
/** What was typed is not a size. */
export const LIMIT_NOT_A_NUMBER = "Type each limit as a number of GB, like 100 or 2.5.";

export const LOCK_TITLE = "Lock the bucket";
export const LOCK_RECOMMENDED = "Recommended";
export const LOCK_TEXT =
  "A lock stops anything outside Doklin from deleting stored files. Tearing the workspace down asks you to lift it first.";
export const LOCK_SHOW = "Show me how";
export const LOCK_INTRO = `Hand this to your agent, with no secret in it. It adds one rule to the workspace’s bucket on Cloudflare: Drive files younger than ${KEPT_DAYS} days can’t be deleted from outside Doklin. Nothing in Doklin changes.`;
export const COPY_PROMPT = "Copy prompt";
export const PROMPT_COPIED = "Copied ✓";
export const BACK = "Back";

/** *Delete everything…* always says it: the worker cannot see a lock. */
export const WIPE_LOCK_NOTE = `If the bucket has a lock on Drive files, files younger than ${KEPT_DAYS} days stay in it until the lock lets go.`;
/** The erase's card when a lock held Drive files: the bucket is not empty. */
export const wipedKeptTitle = (purged: number, kept: number): string =>
  `Erased ${count(purged)} object${purged === 1 ? "" : "s"} — ${count(kept)} Drive file${kept === 1 ? "" : "s"} stay${kept === 1 ? "s" : ""} in the bucket`;
export const wipedKeptWhy = (kept: number): string =>
  `A bucket lock holds ${kept === 1 ? "it" : "them"}. The prompt below lifts the lock, and the bucket empties itself within two days.`;
