// Every file this folder's history holds and the folder itself does not.
// Apple Notes' shape: always in
// sight at the foot of the sidebar — a bin and its count in the footer bar —
// opening in the sidebar's own column, because deletion is the moment nobody
// goes looking for a menu.
//
// This is the surface for the case the macOS Trash misses: a file deleted on
// another Mac, one deleted before the Trash was emptied, or a mass-delete
// confirmed at the sync's prompt. The store is not the Trash, so emptying
// the Trash changes nothing here.
//
// A section's list covers what is shared from inside it. Each shared folder
// keeps a history of its own, so its deleted files are listed here with the
// section's and come back in their own folder. And something shared that
// was deleted for everyone is listed whole, for whoever can restore it: it
// is the domain that keeps it, thirty days, with its people and its history.
//
// Library's list has the private libraries too, which sit beside it: one
// that was deleted, for the people who were in it, any of whom restores it;
// and for the workspace's superadmin one left with nobody — its last person
// was removed from the workspace — which they take over.

import { useCallback, useMemo, useState } from "react";
import { timeAgo, type CloudSpace, type CloudUnowned } from "./cloud";
import type { DeletedFile, VersionAt } from "./versions";
import { backend, type History } from "./backend";
import { HTML_EXT_RE, MD_EXT_RE, partSuffixOf, stemOf } from "./metaFile";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const basename = (p: string) => p.split(/[\\/]/).pop() || p;
const dirname = (p: string) => {
  const i = p.lastIndexOf("/");
  return i > 0 ? p.slice(0, i) : "";
};
const stripDocExt = (name: string) => name.replace(MD_EXT_RE, "").replace(HTML_EXT_RE, "");

/** A deleted file's last content, as a version to read or to bring back. */
export const lastSeen = (file: DeletedFile): VersionAt => ({ ts: file.lastSeenMs, hash: file.hash, path: file.path, kept: null });

/** A deleted document, as one row: the file it opens as (its markdown, else
 *  its html) and every file of it, its sidecar and its view too. It comes
 *  back whole: a note never returns without its comments, its links' records
 *  or its look. Grouped
 *  as the iPhone groups them (`DeletedDocument.group`,
 *  ios/DoklinKit/Sources/DoklinKit/Models/HistoryWords.swift): change both. */
export type DeletedDocument = { primary: DeletedFile; files: DeletedFile[] };

/** The folder and stem a note, its page, its sidecar and its view are one
 *  document by; null for a file that is no document's. */
function documentKey(path: string): string | null {
  const part = partSuffixOf(path);
  const stem = part
    ? path.slice(0, -part.length)
    : MD_EXT_RE.test(path) || HTML_EXT_RE.test(path)
      ? stemOf(path)
      : null;
  return stem === null ? null : stem.toLowerCase();
}

/** The deleted files of one folder as documents, the most recently seen
 *  first. */
export function deletedDocuments(files: DeletedFile[]): DeletedDocument[] {
  const byKey = new Map<string, DeletedFile[]>();
  for (const file of files) {
    const key = documentKey(file.path) ?? `file\0${file.path}`;
    byKey.set(key, [...(byKey.get(key) ?? []), file]);
  }
  const rank = (f: DeletedFile) => (MD_EXT_RE.test(f.path) ? 0 : HTML_EXT_RE.test(f.path) ? 1 : 2);
  const seen = (d: DeletedDocument) => Math.max(...d.files.map((f) => f.lastSeenMs));
  return [...byKey.values()]
    .map((members) => {
      const ranked = [...members].sort((a, b) => rank(a) - rank(b));
      return { primary: ranked[0], files: ranked };
    })
    .sort((a, b) => seen(b) - seen(a));
}

/** Where a restore lands when the old path is occupied:
 *  ` (restored)`, before the extension, numbered if that is taken too. */
export function restoredName(path: string, n = 1): string {
  const part = partSuffixOf(path);
  const dot = part ? path.length - part.length : path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const hasExt = dot > slash + 1;
  const stem = hasExt ? path.slice(0, dot) : path;
  const ext = hasExt ? path.slice(dot) : "";
  return `${stem} (restored${n > 1 ? ` ${n}` : ""})${ext}`;
}

/** The absolute path each file of a deleted document comes back to: its
 *  own, unless something lives at one of them now — then all of them beside
 *  it, under one name, so they stay one document. */
export async function restoreTargets(root: string, doc: DeletedDocument): Promise<[DeletedFile, string][]> {
  const at = (n: number): [DeletedFile, string][] =>
    doc.files.map((f) => [f, n === 0 ? `${root}/${f.path}` : restoredName(`${root}/${f.path}`, n)]);
  for (let n = 0; n < 100; n += 1) {
    const candidate = at(n);
    const taken = await Promise.all(candidate.map(([, path]) => backend.documents.exists(path)));
    if (!taken.some(Boolean)) return candidate;
  }
  return at(Date.now());
}

/** One folder's deleted files: the folder is its store's root, where a
 *  file comes back. */
export type DeletedIn = { root: string; files: DeletedFile[] };

/** How long the domain keeps something shared that was deleted
 *  (`DELETED_KEPT_MS`, cloud-worker/src/sweep.ts; `DeletedShare.keptDays`
 *  on the iPhone, which words a deleted share's row the same — change all
 *  three). */
const SHARE_KEPT_DAYS = 30;

/** "kept 12 more days", of something deleted at `deletedAt`
 *  (`DeletedShare.kept`, ios/DoklinKit — change both). */
const keptLine = (deletedAt: number): string => {
  const left = Math.max(1, Math.ceil(SHARE_KEPT_DAYS - (Date.now() - deletedAt) / 86_400_000));
  return `kept ${left} more ${left === 1 ? "day" : "days"}`;
};

/** What a deleted share is, in its row. The iPhone's rows say the same, and
 *  so does its line under a library left with nobody (`DeletedShare.words`,
 *  `UnownedLibrary.words`, ios/DoklinKit — change both). */
const KIND_WORDS: Record<CloudSpace["kind"], string> = {
  folder: "shared folder",
  document: "shared document",
  team: "private library",
  private: "My files",
};

export default function RecentlyDeleted({
  history,
  root,
  folders,
  shares = [],
  unowned = [],
  onBackToFiles,
  onOpen,
  onRestored,
  onRestoreShare,
  onTakeOver,
  onError,
}: {
  /** What brings a file back. Null where the platform keeps no store of
   *  what was deleted (a browser): then only what was shared and deleted is
   *  listed, which the domain keeps. */
  history: History | null;
  /** The folder this list is of: Library's, or a section's. */
  root: string;
  /** What `versions_deleted` answered, for `root` and for each shared
   *  folder inside it. The app owns the lists: the sidebar's row needs the
   *  same count, and reading one costs a walk of the retained snapshots —
   *  so it is read once, not once per surface. */
  folders: DeletedIn[];
  /** What was shared from here and deleted for everyone, that this person
   *  can still restore — in Library's list, the private libraries they
   *  were in. */
  shares?: CloudSpace[];
  /** The private libraries left with nobody: the superadmin's to take
   *  over, in Library's list. */
  unowned?: CloudUnowned[];
  onBackToFiles: () => void;
  /** Show the last content, read-only, in the version preview. */
  onOpen: (file: DeletedFile, root: string) => void;
  /** A file came back, at this absolute path. */
  onRestored: (path: string) => void;
  /** Bring a deleted share back; resolves once it is. */
  onRestoreShare?: (share: CloudSpace) => Promise<void>;
  /** Take over a library left with nobody; resolves once it is theirs. */
  onTakeOver?: (library: CloudUnowned) => Promise<void>;
  onError?: (message: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const documents = useMemo(
    () => folders.flatMap((folder) => deletedDocuments(folder.files).map((doc) => ({ ...doc, root: folder.root }))),
    [folders],
  );

  const restoreShare = useCallback(
    async (share: CloudSpace) => {
      if (busy || !onRestoreShare) return;
      setBusy(share.id);
      try {
        await onRestoreShare(share);
      } catch (e) {
        onError?.(errText(e));
      } finally {
        setBusy(null);
      }
    },
    [busy, onRestoreShare, onError],
  );

  const takeOver = useCallback(
    async (library: CloudUnowned) => {
      if (busy || !onTakeOver) return;
      setBusy(library.id);
      try {
        await onTakeOver(library);
      } catch (e) {
        onError?.(errText(e));
      } finally {
        setBusy(null);
      }
    },
    [busy, onTakeOver, onError],
  );

  // The sidecar and the view first, as a save writes the sidecar: a note on
  // disk always finds the records it uses.
  const restore = useCallback(
    async (doc: DeletedDocument, root: string) => {
      if (busy || !history) return;
      setBusy(`${root}/${doc.primary.path}`);
      try {
        const targets = await restoreTargets(root, doc);
        const order = [...targets].sort(([a], [b]) => Number(!partSuffixOf(a.path)) - Number(!partSuffixOf(b.path)));
        for (const [file, target] of order) {
          await history.restore(root, target, lastSeen(file));
        }
        onRestored(targets[0][1]);
      } catch (e) {
        onError?.(`Couldn't bring that file back: ${errText(e)}`);
      } finally {
        setBusy(null);
      }
    },
    [busy, onRestored, onError, history],
  );
  // Where a row's file was, as this list's folder names it.
  const where = (folder: string, path: string) => {
    const within = folder === root ? "" : folder.slice(root.length + 1);
    return [within, dirname(path)].filter(Boolean).join("/") || basename(root);
  };

  return (
    <aside className="sidebar ws-deleted" aria-label="Recently deleted" data-testid="recently-deleted">
      <div className="sidebar-header ws-search-header">
        <button className="sidebar-header-button" onClick={onBackToFiles} title="Back to files">
          <BackIcon />
          <span className="sidebar-header-name">Recently deleted</span>
        </button>
      </div>

      <div className="sidebar-body ws-deleted-body">
        {documents.length === 0 && shares.length === 0 && unowned.length === 0 && (
          <div className="sidebar-message" data-testid="deleted-empty">
            {history ? "Nothing has been deleted from this folder." : "Nothing shared from here has been deleted."}
          </div>
        )}
        {(documents.length > 0 || shares.length > 0 || unowned.length > 0) && (
          <ul className="ws-deleted-list">
            {unowned.map((library) => (
              <li className="ws-deleted-row" key={library.id} data-testid="deleted-unowned" data-library={library.name}>
                <div className="ws-deleted-name">{library.name}</div>
                <div className="ws-deleted-sub is-whole">
                  {["private library", "nobody is in it", keptLine(library.deletedAt)].join(" · ")}
                </div>
                <div className="ws-deleted-actions">
                  <button
                    className="modal-btn"
                    data-testid="deleted-take-over"
                    disabled={busy === library.id || !onTakeOver}
                    title="You become the one person in it, and it comes back with its history"
                    onClick={() => void takeOver(library)}
                  >
                    {busy === library.id ? "Taking it over…" : "Take over"}
                  </button>
                </div>
              </li>
            ))}
            {shares.map((share) => {
              const library = share.kind === "team";
              return (
                <li
                  className="ws-deleted-row"
                  key={share.id}
                  data-testid="deleted-share"
                  data-share={share.id}
                  data-library={library ? share.name : undefined}
                >
                  <div className="ws-deleted-name">{share.name}</div>
                  <div className="ws-deleted-sub is-whole">
                    {[KIND_WORDS[share.kind], `deleted ${timeAgo(share.deletedAt ?? 0)}`, keptLine(share.deletedAt ?? 0)].join(" · ")}
                  </div>
                  <div className="ws-deleted-actions">
                    <button
                      className="modal-btn"
                      data-testid="deleted-share-restore"
                      disabled={busy === share.id || !onRestoreShare}
                      title={
                        library
                          ? "It comes back for everyone in it, with its history"
                          : "It comes back for everyone it was shared with, with its history"
                      }
                      onClick={() => void restoreShare(share)}
                    >
                      {busy === share.id ? "Bringing it back…" : "Restore"}
                    </button>
                  </div>
                </li>
              );
            })}
            {documents.map(({ primary: file, files: all, root: folder }) => {
              const key = `${folder}/${file.path}`;
              return (
                <li className="ws-deleted-row" key={key} data-testid="deleted-row" data-path={file.path}>
                  <div className="ws-deleted-name" title={file.path}>
                    {stripDocExt(basename(file.path))}
                  </div>
                  <div className="ws-deleted-sub">
                    {[where(folder, file.path), `last seen ${timeAgo(file.lastSeenMs)}`].join(" · ")}
                  </div>
                  <div className="ws-deleted-actions">
                    <button
                      className="modal-btn"
                      data-testid="deleted-restore"
                      disabled={busy === key}
                      onClick={() => void restore({ primary: file, files: all }, folder)}
                    >
                      {busy === key ? "Bringing it back…" : "Restore"}
                    </button>
                    <button className="modal-btn" data-testid="deleted-open" onClick={() => onOpen(file, folder)}>
                      Open
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

function BackIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}
