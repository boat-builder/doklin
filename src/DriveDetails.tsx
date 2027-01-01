// What the Drive says of one file (docs/drive.md, *What the apps
// show*): in the panel beside the folder — thumbnail, name, kind and size,
// Open, Share…, delete — the dot's sentence, its versions newest first,
// where it is (with Copy path), who can open it and its SHA-256. The viewer's Details panel
// is this too, without the thumbnail and Open.
//
// With *Links*: Copy link (the file's, and one pinned to a version from a
// version's row), Used in — the documents that link to it, each opening the
// document — and the question before a delete of a file documents use.
// Comments come with theirs: until then they are left out, never stood in
// for (rule 10).
//
// With *Tags, descriptions and search*: under the name and kind the
// description, written in place, then the tags row — the documents' own
// (TagsRow.tsx), handed the file's rows — then the buttons; below them
// Created and Edited, each with who: the file's Info. Neither a description
// nor a tag is an edit: the file's version and Edited stay.
//
// Versions are read when the panel shows a file and after a change made
// here; nothing is kept past it.

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { backend } from "./backend";
import { documentName } from "./docLinks";
import type { Person } from "./docPeople";
import { DriveRefused, unseen, type DriveFile, type DriveFileInfo, type DriveTagSet, type DriveUse, type DriveVersion } from "./drive";
import { DriveIcon, DriveThumb } from "./DriveIcons";
import { useDriveNames } from "./drivePeople";
import { driveLinks } from "./driveLinks";
import { UsedDeleteQuestion } from "./DriveQuestions";
import { DriveHostContext, driveFilePath, driveStore, folderTrail, othersIn, readersOf, sectionOf, trailTo, useDriveStore } from "./driveStore";
import { DriveShareDialog, type DriveShareTarget } from "./ShareDialog";
import { TagsRow, type RowPeople } from "./TagsRow";
import {
  ACCESS,
  ACCESS_ONLY_YOU,
  ADD_DESCRIPTION,
  CANCEL,
  COPIED,
  COPY_LINK,
  COPY_PATH,
  CREATED,
  CURRENT,
  DELETE,
  DESCRIPTION_LABEL,
  DESC_MAX,
  DOWNLOAD_VERSION,
  DRIVE_LOADING,
  EDITED,
  EDIT_DESCRIPTION,
  MAKE_CURRENT,
  MORE_VERSIONS,
  OPEN,
  SAVE,
  SHA256,
  SHARE,
  SHARED_WITH_ME,
  SHA_COPY,
  TAGS,
  USED_IN,
  USED_IN_MORE,
  USED_IN_NONE,
  VERSIONS,
  VERSIONS_DROP,
  WHERE,
  accessEveryone,
  accessPeople,
  copyVersionLink,
  descriptionCount,
  factBy,
  factByVersion,
  kindLine,
  noteShared,
  shaShort,
  sizeWords,
  toldOnce,
  unseenLine,
  versionFrom,
  versionLabel,
  versionLine,
  whenWords,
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
  // What the domain says of the file itself: the documents that link to it,
  // and the way down to it inside a share, which the places' folders do not
  // name. Of the file it was read for.
  const [info, setInfo] = useState<{ file: string; info: DriveFileInfo } | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ uses: number; more: boolean } | null>(null);
  const host = useContext(DriveHostContext);
  const usedRef = useRef<HTMLElement>(null);
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);

  // The description being written: its text, while the box is open.
  const [draft, setDraft] = useState<string | null>(null);
  const draftBox = useRef<HTMLTextAreaElement>(null);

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

  // Read when the panel shows the file, and again when it is renamed or
  // moved here (rule 9).
  useEffect(() => {
    if (!drive) return;
    let live = true;
    setInfoError(null);
    void drive.file(root, file.space, file.id).then(
      (got) => live && setInfo({ file: file.id, info: got }),
      (e) => live && setInfoError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [drive, root, file.space, file.id, file.folder, file.name]);
  const known = info && info.file === file.id ? info.info : null;
  const within = known?.trail ?? null;
  const uses = known?.usedIn ?? null;

  // *Show the documents*: Used in, brought into view once it is read.
  useEffect(() => {
    if (held.showUses !== file.id || uses === null) return;
    const el = usedRef.current;
    driveStore.showUses(null);
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
    el.classList.remove("is-shown");
    // Drawn again, so the mark plays each time it is asked for.
    void el.offsetWidth;
    el.classList.add("is-shown");
  }, [held.showUses, file.id, uses]);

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

  const removeNow = () =>
    act(async () => {
      if (!drive) return;
      if (sharedFile) await drive.shareDelete(root, sharedFile.id);
      else await drive.fileDelete(root, file.space, file.id);
      driveLinks.forget(file.id);
      onDeleted(file);
    });

  /** Delete: asked first when documents use the file (*Replacing a file*);
   *  a delete of a file nothing uses asks nothing. */
  const remove = () =>
    act(async () => {
      if (!drive) return;
      // What the panel read may be from before a link was made: asked now.
      const now = await drive.file(root, file.space, file.id).catch(() => known);
      if (now && now.usedIn.length > 0) setAsking({ uses: now.usedIn.length, more: now.usedInMore === true });
      else await removeNow();
    });

  /* ---------- The description and the tags ---------- */

  // Opened: the caret at the end of what is there.
  const writing = draft !== null;
  useEffect(() => {
    const box = draftBox.current;
    if (!writing || !box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [writing]);

  const saveDescription = () =>
    act(async () => {
      if (!drive || draft === null) return;
      const description = draft.trim();
      if (description !== file.description) onChanged((await drive.fileChange(root, file.space, file.id, { description })).file);
      setDraft(null);
    });

  /** Set tags of the file, or remove them: its row as it is after, and a
   *  note of whom a person tag's change told. */
  const setTags = useCallback(
    async (set: DriveTagSet[]) => {
      if (!drive) return;
      setError(null);
      try {
        const answer = await drive.tags(root, file.space, file.id, set);
        onChangedRef.current(answer.file);
        if (answer.told && answer.told.length > 0) driveStore.note(toldOnce(answer.told.map(names.plain)));
      } catch (e) {
        setError(errText(e));
      }
    },
    [drive, root, file.space, file.id, names],
  );
  const setTagsRef = useRef(setTags);
  setTagsRef.current = setTags;

  // Whom a person tag can name: the workspace's people, those who can open
  // the file first. The tag's row holds whom it names, so no record does.
  const readers = useMemo(() => readersOf(held, file.space, meId), [held, file.space, meId]);
  const tagPeople = useMemo(
    (): RowPeople => ({
      list: names.mentioned,
      readers,
      records: [],
      onPick: (tag: string, person: Person) => void setTagsRef.current([{ name: tag, value: person.name, person: person.id }]),
    }),
    [names.mentioned, readers],
  );

  /** A tag made from this panel's *New tag…*: the file gets its value. */
  const giveNew = async (name: string, value: string, person?: Person): Promise<string | null> => {
    if (!drive) return null;
    try {
      const answer = await drive.tags(root, file.space, file.id, [person ? { name, value: person.name, person: person.id } : { name, value }]);
      onChangedRef.current(answer.file);
      if (answer.told && answer.told.length > 0) driveStore.note(toldOnce(answer.told.map(names.plain)));
      return null;
    } catch (e) {
      return errText(e);
    }
  };

  const openUse = (use: DriveUse) => (e: React.MouseEvent) => host?.openDocument(use, e.metaKey || e.ctrlKey);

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
  // Its own trail is asked with the file: until it is there, no path is offered.
  const path = within || sharedFile ? driveFilePath(held, file, within ?? []) : null;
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
    if (listing) driveStore.sawShares(file.space, listing);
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
        {draft === null ? (
          <button
            type="button"
            className={`drive-desc${file.description === "" ? " is-none" : ""}`}
            aria-label={file.description === "" ? undefined : EDIT_DESCRIPTION}
            title={file.description === "" ? undefined : EDIT_DESCRIPTION}
            data-testid="drive-desc"
            onClick={() => setDraft(file.description)}
          >
            {file.description === "" ? ADD_DESCRIPTION : file.description}
          </button>
        ) : (
          <div className="drive-desc-edit">
            <label className="drive-muted drive-sm" htmlFor={`drive-desc-${file.id}`}>
              {DESCRIPTION_LABEL}
            </label>
            <textarea
              ref={draftBox}
              id={`drive-desc-${file.id}`}
              className="drive-desc-box"
              data-testid="drive-desc-box"
              value={draft}
              maxLength={DESC_MAX}
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // The box's own: Esc puts it away (never the viewer), ⌘↩ saves.
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setDraft(null);
                } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void saveDescription();
                }
              }}
            />
            <div className="drive-desc-acts">
              <span className="drive-muted drive-sm" data-testid="drive-desc-count">
                {descriptionCount([...draft].length)}
              </span>
              <button type="button" className="drive-btn is-ghost is-compact" disabled={busy} onClick={() => setDraft(null)}>
                {CANCEL}
              </button>
              <button type="button" className="drive-btn is-primary is-compact" disabled={busy} data-testid="drive-desc-save" onClick={() => void saveDescription()}>
                {SAVE}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="drive-details-tags" aria-label={TAGS} data-testid="drive-details-tags">
        <TagsRow
          head=""
          file={file.tags ?? []}
          list={host?.tags ?? []}
          readOnly={!drive}
          onSet={(name, value) => void setTags([{ name, value }])}
          onNewTag={
            host?.newTag
              ? () => host.newTag?.({ people: { list: names.mentioned, readers }, give: (def, value, person) => giveNew(def.name, value, person) })
              : undefined
          }
          onEditTag={host?.editTag}
          people={tagPeople}
        />
      </div>
      <div className="drive-details-acts">
        {inGrid && (
          <button type="button" className="drive-btn is-primary" data-testid="drive-details-open" onClick={() => onViewVersion(file.version)}>
            {OPEN}
          </button>
        )}
        <button type="button" className="drive-btn" data-testid="drive-details-copy-link" onClick={() => void driveStore.copyLink(file)}>
          <DriveIcon name="link" />
          {COPY_LINK}
        </button>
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
      <dl className="drive-facts is-info" data-testid="drive-details-info">
        <dt>{CREATED}</dt>
        <dd title={new Date(file.createdAt).toLocaleString()}>
          {whenWords(file.createdAt)}
          <span className="drive-muted drive-sm">{factBy(names.name(file.createdBy))}</span>
        </dd>
        <dt>{EDITED}</dt>
        <dd title={new Date(file.at).toLocaleString()}>
          {whenWords(file.at)}
          <span className="drive-muted drive-sm">{factByVersion(names.name(file.by), file.version)}</span>
        </dd>
      </dl>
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
                  {/* Shown while the pointer or the keys are on the row: the
                      words make room for it, and nothing else moves. */}
                  <button
                    type="button"
                    className="drive-btn is-ghost is-icon is-compact drive-version-link"
                    aria-label={copyVersionLink(v.version)}
                    title={copyVersionLink(v.version)}
                    data-testid={`drive-version-link-${v.version}`}
                    onClick={() => void driveStore.copyLink(file, v.version)}
                  >
                    <DriveIcon name="link" />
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
      <section ref={usedRef} className="drive-used" aria-label={USED_IN} data-testid="drive-used-in">
        <div className="drive-details-head">
          <strong>{USED_IN}</strong>
        </div>
        {uses === null && !infoError && <p className="drive-muted">{DRIVE_LOADING}</p>}
        {uses === null && infoError && <p className="drive-muted">{infoError}</p>}
        {uses !== null && uses.length === 0 && (
          <p className="drive-muted" data-testid="drive-used-none">
            {USED_IN_NONE}
          </p>
        )}
        {uses !== null && uses.length > 0 && (
          <ul className="drive-used-list">
            {uses.map((use) => {
              const path = host?.documentPath(use) ?? use.path;
              const cut = path.lastIndexOf("/");
              return (
                <li key={`${use.space}/${use.file}`}>
                  <button type="button" className="drive-used-row" title={path} disabled={!host} data-testid="drive-used-row" onClick={openUse(use)}>
                    <DriveIcon name="doc" />
                    <span className="drive-used-words">
                      <span className="drive-used-name">{documentName(path)}</span>
                      {cut > 0 && <span className="drive-muted drive-sm">{path.slice(0, cut).split("/").join(" / ")}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {known?.usedInMore && <p className="drive-muted drive-sm">{USED_IN_MORE}</p>}
      </section>
      <hr className="drive-hr" />
      <dl className="drive-facts">
        <dt>{WHERE}</dt>
        <dd>
          <span data-testid="drive-details-where">{where}</span>
          {path !== null && (
            <button type="button" className="drive-copy" title={path} data-testid="drive-details-copy-path" onClick={() => driveStore.copyPath(path)}>
              {COPY_PATH}
            </button>
          )}
        </dd>
        <dt>{ACCESS}</dt>
        <dd data-testid="drive-details-access">{access}</dd>
        <dt>{SHA256}</dt>
        <dd>
          <button type="button" className="drive-copy is-mono" title={SHA_COPY} aria-label={SHA_COPY} onClick={copySha}>
            {copied ? COPIED : shaShort(file.sha256)}
          </button>
        </dd>
      </dl>
      {asking && (
        <UsedDeleteQuestion
          name={file.name}
          uses={asking.uses}
          more={asking.more}
          onCancel={() => setAsking(null)}
          onDelete={async () => {
            setAsking(null);
            await removeNow();
          }}
        />
      )}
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
