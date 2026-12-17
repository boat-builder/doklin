// What the Drive says of one file (docs/drive-plan.md, *What the apps
// show*): in the panel beside the folder — thumbnail, name, kind and size,
// Open, Share…, delete — the dot's sentence, its versions newest first,
// where it is, who can open it and its SHA-256. The viewer's Details panel
// is this too, without the thumbnail and Open.
//
// Copy link and Used in come with *Links*, comments with theirs: until then
// they are left out, never stood in for (rule 10).
//
// Versions are read when the panel shows a file and after a change made
// here; nothing is kept past it.

import { useCallback, useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { DriveRefused, unseen, type DriveCrumb, type DriveFile, type DriveVersion } from "./drive";
import { DriveIcon, DriveThumb } from "./DriveIcons";
import { useDriveNames } from "./drivePeople";
import { driveStore, folderTrail, othersIn, sectionOf, trailTo, useDriveStore } from "./driveStore";
import { DriveShareDialog, type DriveShareTarget } from "./ShareDialog";
import {
  ACCESS,
  ACCESS_ONLY_YOU,
  COPIED,
  CURRENT,
  DELETE,
  DOWNLOAD_VERSION,
  DRIVE_LOADING,
  MAKE_CURRENT,
  MORE_VERSIONS,
  OPEN,
  SHA256,
  SHARE,
  SHARED_WITH_ME,
  SHA_COPY,
  VERSIONS,
  VERSIONS_DROP,
  WHERE,
  accessEveryone,
  accessPeople,
  kindLine,
  noteShared,
  shaShort,
  sizeWords,
  unseenLine,
  versionFrom,
  versionLabel,
  versionLine,
} from "./driveWords";

export type DriveDetailsProps = {
  root: string;
  file: DriveFile;
  meId: string | null;
  /** true in the grid's panel: thumbnail, name, kind, size and the buttons on top; false in the viewer's side panel (no thumbnail, no Open). */
  inGrid: boolean;
  /** The version the viewer shows; Details marks it. */
  showing?: number;
  /** A version's row chosen: in the grid this opens the viewer at that version; in the viewer it shows it in place. */
  onViewVersion: (version: number) => void;
  /** The file changed here (Make current, a rename, a version dropped on Versions): its row as it is now. */
  onChanged: (file: DriveFile) => void;
  /** The file was deleted here. */
  onDeleted: (file: DriveFile) => void;
};

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export default function DriveDetails({ root, file, meId, inGrid, showing, onViewVersion, onChanged, onDeleted }: DriveDetailsProps) {
  const drive = backend.drive;
  const held = useDriveStore();
  const names = useDriveNames(root, meId);

  const [versions, setVersions] = useState<DriveVersion[] | null>(null);
  const [next, setNext] = useState<string | number | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The way down to it inside a share, which the places' folders do not name.
  const [within, setWithin] = useState<DriveCrumb[] | null>(null);
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);

  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const readVersions = useCallback(async () => {
    if (!drive) return;
    try {
      const page = await drive.versions(root, file.space, file.id);
      setVersions(page.versions);
      setNext(page.next);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [drive, root, file.space, file.id]);

  // Read for the file shown, and again when its current version moves.
  useEffect(() => {
    setVersions(null);
    setNext(undefined);
    setError(null);
  }, [file.id]);
  useEffect(() => {
    void readVersions();
  }, [readVersions, file.version]);

  // A version dropped on Versions, or uploaded from anywhere on this
  // device: the row as the commit answered it.
  useEffect(() => {
    return drive?.onUploaded((e) => {
      if (e.root === root && e.committed.file.id === file.id && !e.committed.unchanged) onChangedRef.current(e.committed.file);
    });
  }, [drive, root, file.id]);

  const section = sectionOf(held, file.space);
  const share = section ? null : (held.shares[file.space] ?? null);
  // A shared file is its share: it is deleted and shared as the share is.
  const sharedFile = share?.kind === "file" ? share : null;
  const withMe = held.seats[file.space] === "shared";

  useEffect(() => {
    setWithin(null);
    if (!drive || section || file.folder === "") return;
    let live = true;
    void drive
      .file(root, file.space, file.id)
      .then((info) => live && setWithin(info.trail))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [drive, root, section, file.space, file.id, file.folder]);

  const moreVersions = async () => {
    if (!drive || next === undefined) return;
    try {
      const page = await drive.versions(root, file.space, file.id, next);
      setVersions((prev) => [...(prev ?? []), ...page.versions]);
      setNext(page.next);
    } catch (e) {
      setError(errText(e));
    }
  };

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const makeCurrent = (version: number) =>
    act(async () => {
      if (!drive) return;
      try {
        onChanged(await drive.makeCurrent(root, file.space, file.id, version, file.version));
      } catch (e) {
        // Somebody uploaded meanwhile: show what is current now, and say so.
        if (e instanceof DriveRefused && e.code === "moved_on") {
          const info = await drive.file(root, file.space, file.id).catch(() => null);
          if (info) onChanged(info.file);
        }
        throw e;
      }
    });

  const download = (version: number) =>
    act(async () => {
      if (!drive) return;
      const saved = await drive.download(root, { space: file.space, file: file.id, version, name: file.name });
      // Downloaded to open it: the current version is seen from now on.
      if (saved && version === file.version && unseen(file)) {
        await drive.seen(root, file.space, file.id, version).catch(() => {});
        onChanged({ ...file, seen: version });
      }
    });

  const remove = () =>
    act(async () => {
      if (!drive) return;
      if (sharedFile) await drive.shareDelete(root, sharedFile.id);
      else await drive.fileDelete(root, file.space, file.id);
      onDeleted(file);
    });

  const copySha = () =>
    void navigator.clipboard.writeText(file.sha256).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => {},
    );

  // Where it is: its section, or where its share sits, then the folders.
  const steps = trailTo(held, file.space, section ? folderTrail(held, file.space, file.folder) : (within ?? []), SHARED_WITH_ME);
  const where = (sharedFile ? steps.slice(0, -1) : steps).map((s) => s.name).join(" / ");
  const access =
    section?.kind === "library"
      ? accessEveryone(held.workspace)
      : section?.kind === "private"
        ? ACCESS_ONLY_YOU
        : accessPeople(othersIn(held, file.space, meId, names.plain));

  // Nothing in Library is shared on its own: everyone has it.
  const canShare = file.space !== "" && section?.kind !== "library";
  // What was shared with this person is its owner's to delete.
  const canDelete = !(sharedFile && withMe);
  const shareTarget: DriveShareTarget = sharedFile
    ? { name: file.name, parent: "", item: { file: file.id }, share: sharedFile, owner: sharedFile.owner }
    : {
        name: file.name,
        parent: file.space,
        item: { file: file.id },
        share: null,
        owner: section?.kind === "private" ? (meId ?? "") : (share?.owner ?? ""),
      };

  // Shared: it is in its own section now. Its row there, for whoever shows it.
  const afterShared = async (people: string[]) => {
    driveStore.note(noteShared(file.name, people));
    driveStore.touch();
    if (!drive || sharedFile) return driveStore.refreshPlaces();
    const listing = await drive.list(root, file.space, file.folder).catch(() => null);
    const made = listing?.shares.find((s) => s.file?.id === file.id);
    if (listing) driveStore.sawShares(listing.shares, { space: file.space, folder: file.folder });
    if (made?.file) onChanged(made.file);
  };

  return (
    <div className={`drive-details${inGrid ? " is-in-grid" : ""}`} data-testid="drive-details">
      {inGrid && <DriveThumb root={root} file={file} />}
      <div>
        <div className="drive-details-name" data-testid="drive-details-name">
          {file.name}
        </div>
        <div className="drive-muted">{kindLine(file.kind, file.type, file.size)}</div>
      </div>
      <div className="drive-details-acts">
        {inGrid && (
          <button type="button" className="drive-btn is-primary" data-testid="drive-details-open" onClick={() => onViewVersion(file.version)}>
            {OPEN}
          </button>
        )}
        {canShare && (
          <button type="button" className="drive-btn" data-testid="drive-details-share" onClick={() => setSharing(true)}>
            {SHARE}
          </button>
        )}
        {canDelete && (
          <button
            type="button"
            className="drive-btn is-icon is-danger"
            aria-label={DELETE}
            title={DELETE}
            disabled={busy}
            data-testid="drive-details-delete"
            onClick={() => void remove()}
          >
            <DriveIcon name="trash" />
          </button>
        )}
      </div>
      {unseen(file) && (
        <div className="drive-unseen" data-testid="drive-details-unseen">
          <span className="drive-dot" aria-hidden />
          <span>{unseenLine(names.plain(file.by), file.version, file.at)}</span>
        </div>
      )}
      {error && (
        <p className="drive-details-error" role="alert">
          {error}
        </p>
      )}
      <hr className="drive-hr" />
      <section className="drive-versions" aria-label={VERSIONS} data-drive-versions={file.id}>
        <div className="drive-details-head">
          <strong>{VERSIONS}</strong>
          <span className="drive-muted drive-sm">{VERSIONS_DROP}</span>
        </div>
        {versions === null && !error && <p className="drive-muted">{DRIVE_LOADING}</p>}
        {versions !== null && (
          <ul className="drive-version-list">
            {versions.map((v) => {
              const current = v.version === file.version;
              return (
                <li key={v.id} className={`drive-version${showing === v.version ? " is-showing" : ""}`} data-testid={`drive-version-${v.version}`}>
                  <button
                    type="button"
                    className="drive-version-go"
                    aria-label={versionLabel(v.version)}
                    aria-current={showing === v.version ? "true" : undefined}
                    onClick={() => onViewVersion(v.version)}
                  >
                    <span className="drive-av" aria-hidden>
                      {v.version}
                    </span>
                    <span className="drive-version-words">
                      <span className="drive-version-by">{versionLine(names.name(v.by), v.at)}</span>
                      <span className="drive-muted drive-sm">
                        {sizeWords(v.size)}
                        {v.madeFrom !== undefined && ` · ${versionFrom(v.madeFrom)}`}
                      </span>
                    </span>
                  </button>
                  {current ? (
                    <span className="drive-pill">{CURRENT}</span>
                  ) : (
                    <button
                      type="button"
                      className="drive-btn is-compact"
                      disabled={busy}
                      data-testid={`drive-make-current-${v.version}`}
                      onClick={() => void makeCurrent(v.version)}
                    >
                      {MAKE_CURRENT}
                    </button>
                  )}
                  <button
                    type="button"
                    className="drive-btn is-ghost is-icon is-compact"
                    aria-label={DOWNLOAD_VERSION}
                    title={DOWNLOAD_VERSION}
                    disabled={busy}
                    onClick={() => void download(v.version)}
                  >
                    <DriveIcon name="down" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {next !== undefined && (
          <button type="button" className="drive-btn is-ghost is-compact" onClick={() => void moreVersions()}>
            {MORE_VERSIONS}
          </button>
        )}
      </section>
      <hr className="drive-hr" />
      <dl className="drive-facts">
        <dt>{WHERE}</dt>
        <dd data-testid="drive-details-where">{where}</dd>
        <dt>{ACCESS}</dt>
        <dd data-testid="drive-details-access">{access}</dd>
        <dt>{SHA256}</dt>
        <dd>
          <button type="button" className="drive-sha" title={SHA_COPY} aria-label={SHA_COPY} onClick={copySha}>
            {copied ? COPIED : shaShort(file.sha256)}
          </button>
        </dd>
      </dl>
      {sharing && (
        <DriveShareDialog
          root={root}
          workspace={held.workspace}
          names={names}
          target={shareTarget}
          onShared={(people) => void afterShared(people)}
          onStopped={() => {
            driveStore.touch();
            void driveStore.refreshPlaces();
          }}
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}
