// Recently deleted, every section's in one list, newest first
// (docs/drive-plan.md, *What the apps show*): name, where it was, who
// deleted it and when, how many days are left (a warning colour at three or
// fewer), Restore. A deleted folder opens what its delete took, where each
// thing restores on its own. A deleted Drive share is listed by the section
// it sat in, and restored whole, its people with it.
//
// Read when it is shown and after a restore made here.

import { useCallback, useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import type { DriveCrumb, DriveDeletedPage, DriveFile, DriveFolder, DriveShare } from "./drive";
import { DriveIcon, kindIcon } from "./DriveIcons";
import type { DriveNames } from "./drivePeople";
import { driveStore, folderTrail, spaceName, useDriveStore } from "./driveStore";
import {
  SHARED_MARK,
  DAYS_LEFT_WARN,
  DELETED_EMPTY,
  DELETED_HEAD,
  DRIVE_LOADING,
  RESTORE,
  SHOW_MORE,
  daysLeft,
  daysLeftWords,
  deletedBy,
  noteRestored,
  noteRestoredRest,
} from "./driveWords";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Gone =
  | { type: "file"; space: string; file: DriveFile; where: DriveCrumb[] }
  | { type: "folder"; space: string; folder: DriveFolder; where: DriveCrumb[] }
  | { type: "share"; space: string; share: DriveShare & { folder: string }; where: DriveCrumb[] };

const goneAt = (g: Gone): number => (g.type === "file" ? g.file.deletedAt : g.type === "folder" ? g.folder.deletedAt : g.share.deletedAt) ?? 0;
const goneId = (g: Gone): string => (g.type === "file" ? g.file.id : g.type === "folder" ? g.folder.id : g.share.id);
const goneKey = (g: Gone): string => `${g.type}:${goneId(g)}`;
const goneName = (g: Gone): string => (g.type === "file" ? g.file.name : g.type === "folder" ? g.folder.name : g.share.name);

/** What one section's page of Recently deleted lists, each with where it was. */
const goneOf = (space: string, page: DriveDeletedPage): Gone[] => [
  ...page.folders.map((folder): Gone => ({ type: "folder", space, folder, where: page.trails[folder.parent] ?? [] })),
  ...page.files.map((file): Gone => ({ type: "file", space, file, where: page.trails[file.folder] ?? [] })),
  ...(page.shares ?? []).map((share): Gone => ({ type: "share", space, share, where: page.trails[share.folder] ?? [] })),
];

export default function DriveDeleted({ root, names, inside }: { root: string; names: DriveNames; inside?: { space: string; folder: DriveFolder } }) {
  const drive = backend.drive;
  const held = useDriveStore();
  const sections = held.places?.sections;
  const [rows, setRows] = useState<Gone[] | null>(null);
  // The page after, for each section that has one.
  const [more, setMore] = useState<Record<string, string | number>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Only the newest read is shown: one asked for a list left behind
  // (a restore's, as the person went elsewhere) answers nobody.
  const reading = useRef(0);
  const read = useCallback(async () => {
    if (!drive || !sections) return;
    const turn = ++reading.current;
    setError(null);
    try {
      if (inside) {
        // What that folder's delete took: its own listing.
        const listing = await drive.list(root, inside.space, inside.folder.id);
        if (turn !== reading.current) return;
        const where = [...listing.folder.trail, { id: listing.folder.id, name: listing.folder.name || inside.folder.name }];
        setRows([
          ...listing.folders.map((folder): Gone => ({ type: "folder", space: inside.space, folder, where })),
          ...listing.files.map((file): Gone => ({ type: "file", space: inside.space, file, where })),
        ]);
        setMore({});
        return;
      }
      const pages = await Promise.all(sections.map(async (s) => ({ space: s.space, page: await drive.deleted(root, s.space) })));
      if (turn !== reading.current) return;
      const all: Gone[] = [];
      const nexts: Record<string, string | number> = {};
      for (const { space, page } of pages) {
        all.push(...goneOf(space, page));
        if (page.next !== undefined) nexts[space] = page.next;
      }
      setRows(all.sort((a, b) => goneAt(b) - goneAt(a)));
      setMore(nexts);
    } catch (e) {
      if (turn === reading.current) setError(errText(e));
    }
  }, [drive, root, sections, inside]);

  // Another list: nothing of the last one is shown while it is read.
  const insideId = inside?.folder.id;
  useEffect(() => setRows(null), [insideId]);
  useEffect(() => {
    void read();
  }, [read]);

  const readMore = async () => {
    if (!drive) return;
    try {
      const added: Gone[] = [];
      const nexts: Record<string, string | number> = {};
      for (const [space, after] of Object.entries(more)) {
        const page = await drive.deleted(root, space, after);
        added.push(...goneOf(space, page));
        if (page.next !== undefined) nexts[space] = page.next;
      }
      setRows((prev) => [...(prev ?? []), ...added].sort((a, b) => goneAt(b) - goneAt(a)));
      setMore(nexts);
    } catch (e) {
      setError(errText(e));
    }
  };

  /** "Library/Brand": where something is now, by the folders as they are. */
  const pathNow = (space: string, folder: string): string =>
    [spaceName(driveStore.get(), space), ...folderTrail(driveStore.get(), space, folder).map((f) => f.name)].join("/");

  const restore = async (g: Gone) => {
    if (!drive) return;
    setBusy(goneKey(g));
    try {
      if (g.type === "file") {
        const answer = await drive.fileRestore(root, g.space, g.file.id);
        // A restore remakes the folders above it that were deleted.
        await driveStore.refreshFolders(g.space);
        const rest = answer.rest;
        // The deleted folder it was taken with, when more of it stays behind.
        const takenName =
          rest && rest.files > 0
            ? inside?.folder.id === rest.folder
              ? inside.folder.name
              : ((rows ?? []).flatMap((r) => (r.type === "folder" && r.folder.id === rest.folder ? [r.folder.name] : []))[0] ?? null)
            : null;
        driveStore.note(takenName ? noteRestoredRest(answer.file.name, takenName) : noteRestored(answer.file.name, pathNow(g.space, answer.file.folder)));
      } else if (g.type === "folder") {
        const answer = await drive.folderRestore(root, g.space, g.folder.id);
        await driveStore.refreshFolders(g.space);
        driveStore.note(noteRestored(answer.folder.name, pathNow(g.space, answer.folder.parent)));
      } else {
        // Back whole, its people with it, where it sat (its section's top
        // when that folder is gone by then).
        await drive.shareRestore(root, g.share.id);
        const sat = (driveStore.get().folders[g.space] ?? []).some((f) => f.id === g.share.folder) ? g.share.folder : "";
        driveStore.note(noteRestored(g.share.name, pathNow(g.space, sat)));
      }
      void driveStore.refreshDeleted();
      await read();
    } catch (e) {
      driveStore.fail(e);
    } finally {
      setBusy(null);
    }
  };

  const section = (space: string) => spaceName(held, space);

  return (
    <div className="drive-deleted" data-testid="drive-deleted">
      <p className="drive-muted drive-lead">{DELETED_HEAD}</p>
      {error && (
        <p className="drive-error-ink" role="alert">
          {error}
        </p>
      )}
      {rows === null && !error && <p className="drive-muted">{DRIVE_LOADING}</p>}
      {rows !== null && rows.length === 0 && <p className="drive-muted">{DELETED_EMPTY}</p>}
      {rows !== null && rows.length > 0 && (
        <ul className="drive-gone-list">
          {rows.map((g) => {
            const name = goneName(g);
            const at = goneAt(g);
            const by = (g.type === "file" ? g.file.deletedBy : g.type === "folder" ? g.folder.deletedBy : undefined) ?? "";
            const days = daysLeft(at);
            const where = [section(g.space), ...g.where.map((c) => c.name)].filter(Boolean).join(" / ");
            return (
              <li key={goneKey(g)} className="drive-gone" data-testid={`drive-gone-${name}`}>
                <DriveIcon
                  name={g.type === "file" ? kindIcon(g.file.kind) : g.type === "folder" ? "folder" : g.share.file ? kindIcon(g.share.file.kind) : "folder"}
                />
                <span className="drive-gone-name">
                  {g.type === "folder" ? (
                    <button
                      type="button"
                      className="drive-gone-open drive-nm"
                      onClick={() => driveStore.go({ at: "deleted", inside: { space: g.space, folder: g.folder } })}
                    >
                      {name}
                    </button>
                  ) : (
                    <span className="drive-nm">
                      {name}
                      {g.type === "share" && <DriveIcon name="people" size={12} label={SHARED_MARK} className="drive-muted" />}
                    </span>
                  )}
                  <span className="drive-muted drive-sm drive-nm">{where}</span>
                </span>
                <span className="drive-t2 drive-nm">{by ? deletedBy(names.name(by), at) : ""}</span>
                <span className={`drive-sm ${days <= DAYS_LEFT_WARN ? "drive-warn-ink" : "drive-muted"}`}>{at ? daysLeftWords(days) : ""}</span>
                <button type="button" className="drive-btn" disabled={busy !== null} onClick={() => void restore(g)}>
                  {RESTORE}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {Object.keys(more).length > 0 && (
        <button type="button" className="drive-btn is-ghost" onClick={() => void readMore()}>
          {SHOW_MORE}
        </button>
      )}
    </div>
  );
}
