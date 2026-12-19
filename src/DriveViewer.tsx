// The Drive's viewer on the Mac and in a browser (docs/drive.md, *The
// viewer*): one file of a folder over the whole window. A bar (Back with
// the folder's name, the file's name, its versions, "1 of 8", download, on
// the Mac Open, the side panel's switch), the stage, and a side panel that
// is the file's Comments or its Details. ← and → go to the file before and after in the
// folder's own order, and never seek.
//
// The stage is one of six by the file's `view`, the worker's word for how
// it is shown (rule 8): a picture (DriveViewerImage.tsx), a PDF
// (DriveViewerPdf.tsx), a video (DriveViewerVideo.tsx), an audio file
// (DriveViewerAudio.tsx), an HTML file's page (DriveViewerHtml.tsx), or the
// file's card with Download and Open for what cannot be shown here.
//
// Copy link is the file's link (*Links*); a version's row in the Versions
// menu copies one pinned to it. The side panel is Comments
// (DriveComments.tsx) or Details, by the bar's switch, which carries the
// file's count of open threads; C writes a comment, I shows Details.
//
// Every byte comes through `backend.drive`: nothing here fetches, and
// nothing of the Drive is framed but an HTML file's page, under its
// sandbox (*Downloads*, the trap).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { backend, type Drive } from "./backend";
import { useDismiss } from "./dismiss";
import { unseen, type DriveAt, type DriveFile, type DriveVersion } from "./drive";
import DriveComments from "./DriveComments";
import DriveDetails from "./DriveDetails";
import { DriveThumb } from "./DriveIcons";
import { useDriveNames } from "./drivePeople";
import { driveStore } from "./driveStore";
import {
  COMMENTS,
  COPY_LINK,
  CURRENT,
  DETAILS,
  DOWNLOAD,
  DRIVE_LOADING,
  MAKE_CURRENT,
  MORE_VERSIONS,
  NEXT_FILE,
  OPEN,
  PREVIOUS_FILE,
  SIDE_PANEL,
  VERSIONS,
  backTo,
  backToVersion,
  cantPlay,
  cantPreview,
  cantRead,
  cantShow,
  cantUnlock,
  commentsOpen,
  copyVersionLink,
  kindLine,
  noteDownloaded,
  noteDownloading,
  noteMadeCurrent,
  noteOpening,
  olderNote,
  positionWords,
  previewNote,
  sizeWords,
  versionFrom,
  versionLabel,
  versionLine,
} from "./driveWords";
import DriveViewerImage from "./DriveViewerImage";
import { Arriving, Ic, StageSays, keep, kept, sentence, type Cant, type StageKeys, type StageProps } from "./DriveViewerParts";
import DriveViewerAudio from "./DriveViewerAudio";
import DriveViewerHtml from "./DriveViewerHtml";
import { driveLinks } from "./driveLinks";
import DriveViewerPdf from "./DriveViewerPdf";
import DriveViewerVideo from "./DriveViewerVideo";
import { dragWindowFromGap } from "./windowDrag";
import "./styles/driveViewer.css";

export type DriveViewerProps = {
  root: string;
  meId: string | null;
  /** The folder's files, in the order the folder shows them. */
  files: DriveFile[];
  /** Which one is open. */
  index: number;
  /** An older version to show first. */
  version?: number;
  /** Opened from a mention: the panel shows the file's Comments, with the
   *  thread that mentions this person in view. */
  comments?: boolean;
  /** The page of a PDF to open at (its block in a note was turned to it). */
  page?: number;
  /** Opened from a person tag's notification: the panel shows Details. */
  details?: boolean;
  /** Back's label. */
  folderName: string;
  onIndex: (index: number) => void;
  /** Back / Esc. */
  onClose: () => void;
  onChanged: (file: DriveFile) => void;
  onDeleted: (file: DriveFile) => void;
};

/** What the side panel shows. */
type Panel = "comments" | "details" | "none";

/** Something the viewer just did, said over the stage for a moment. */
type Note = { text: string; tone: "plain" | "busy" | "error" };
const NOTE_MS = 4000;

export default function DriveViewer(props: DriveViewerProps) {
  const drive = backend.drive;
  const file = props.files[props.index];
  // A backend with no domain has no Drive, and a folder emptied meanwhile no file.
  if (!drive || !file) return null;
  return createPortal(<Viewer {...props} drive={drive} file={file} />, document.body);
}

function Viewer({
  root,
  meId,
  files,
  index,
  version,
  comments,
  page,
  details,
  folderName,
  onIndex,
  onClose,
  onChanged,
  onDeleted,
  drive,
  file,
}: DriveViewerProps & { drive: Drive; file: DriveFile }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const names = useDriveNames(root, meId);
  const mac = drive.openInApp !== undefined;

  // An older version being looked at, of the file it was chosen on.
  const [older, setOlder] = useState<{ file: string; version: number } | null>(
    version !== undefined && version !== file.version ? { file: file.id, version } : null,
  );
  const showing = older && older.file === file.id && older.version !== file.version ? older.version : file.version;
  const isOlder = showing !== file.version;

  const [panel, setPanel] = useState<Panel>(() => {
    if (comments) return "comments";
    if (details) return "details";
    const was = kept("panel");
    return was === "none" || was === "comments" ? was : "details";
  });
  // The file a mention opened the viewer on: its thread is brought into view.
  const [mentioned] = useState(() => (comments ? file.id : null));
  // An ask to write a comment (C), on the file it was asked for.
  const [write, setWrite] = useState({ file: "", n: 0 });
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  // Why the stage shows the file's card, of the version it was said for.
  const [cant, setCant] = useState<{ key: string; why: Cant } | null>(null);
  const [inset, setInset] = useState(0);
  const stageKeys = useRef<StageKeys | null>(null);
  const stageKey = `${file.id}:${showing}`;

  /* ---------- Versions ---------- */

  // The file's versions, newest first, read for the menu and for an older
  // one's row: who it is from, its size and its thumbnail.
  const [held, setHeld] = useState<{ key: string; versions: DriveVersion[]; next?: string | number; error?: string } | null>(null);
  const heldKey = `${file.id}:${file.version}`;
  const versions = held && held.key === heldKey ? held : null;
  const wanted = menu || isOlder;
  const readVersions = useCallback(
    async (after?: string | number) => {
      try {
        const page = await drive.versions(root, file.space, file.id, after);
        setHeld((was) => ({
          key: heldKey,
          versions: after !== undefined && was?.key === heldKey ? [...was.versions, ...page.versions] : page.versions,
          next: page.next,
        }));
      } catch (e) {
        setHeld((was) => ({ key: heldKey, versions: was?.key === heldKey ? was.versions : [], error: sentence(e) }));
      }
    },
    [drive, root, file.space, file.id, heldKey],
  );
  useEffect(() => {
    if (wanted && !versions) void readVersions();
  }, [wanted, versions, readVersions]);
  // An older one further back than the first page: read on until it is there.
  const olderRow = isOlder ? (versions?.versions.find((v) => v.version === showing) ?? null) : null;
  useEffect(() => {
    if (!isOlder || !versions || olderRow || versions.error) return;
    if (versions.next !== undefined) void readVersions(versions.next);
    // A version the file never had: its current one is what there is.
    else setOlder(null);
  }, [isOlder, versions, olderRow, readVersions]);

  const at: DriveAt = useMemo(
    () => ({ space: file.space, file: file.id, version: showing, name: file.name }),
    [file.space, file.id, file.name, showing],
  );
  // What the stage needs of the version: the file's own row says it of the
  // current one, an older one's comes with its row.
  const shownThumb = isOlder ? olderRow?.thumb : file.thumb;
  const shownSize = isOlder ? olderRow?.size : file.size;

  /* ---------- What the viewer does ---------- */

  const say = useCallback((text: string, tone: Note["tone"] = "plain") => setNote({ text, tone }), []);
  useEffect(() => {
    if (!note || note.tone === "busy") return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  // A note is about the file it was said over.
  useEffect(() => setNote(null), [file.id]);

  const go = useCallback(
    (by: 1 | -1) => {
      if (files.length < 2) return;
      onIndex((index + by + files.length) % files.length);
    },
    [files.length, index, onIndex],
  );

  // A file is this person's to see once its current version is on the
  // screen: an older one, or one that never showed, sends nothing.
  const fileRef = useRef(file);
  fileRef.current = file;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const sent = useRef("");
  // A file opened here leads the picker's Recent (*Files in notes*).
  useEffect(() => {
    driveLinks.used({ space: file.space, file: file.id });
  }, [file.space, file.id]);

  const onShown = useCallback(() => {
    const f = fileRef.current;
    const key = `${f.id}:${f.version}`;
    if (isOlder || !unseen(f) || sent.current === key) return;
    sent.current = key;
    drive.seen(root, f.space, f.id, f.version).then(
      () => {
        const now = fileRef.current;
        if (now.id === f.id && now.version === f.version) {
          onChangedRef.current({ ...now, seen: f.version });
          // Its block in a note loses its dot.
          driveLinks.saw({ ...now, seen: f.version });
        }
      },
      () => {
        // Asked again the next time it is opened.
        sent.current = "";
      },
    );
  }, [drive, root, isOlder]);

  const onCant = useCallback((why: Cant) => setCant({ key: stageKey, why }), [stageKey]);

  const download = async () => {
    // A Mac's download is done when it answers; a browser's is the
    // browser's own from there on.
    say(noteDownloading(file.name), mac ? "busy" : "plain");
    try {
      const saved = await drive.download(root, at);
      if (!saved) setNote(null);
      else if (mac) say(noteDownloaded(file.name));
    } catch (e) {
      say(sentence(e), "error");
    }
  };

  const openInApp = async () => {
    if (!drive.openInApp) return;
    say(noteOpening(file.name), "busy");
    try {
      await drive.openInApp(root, at);
      say(noteOpening(file.name));
    } catch (e) {
      say(sentence(e), "error");
    }
  };

  const makeCurrent = async () => {
    if (!isOlder || busy) return;
    setBusy(true);
    try {
      const made = await drive.makeCurrent(root, file.space, file.id, showing, file.version);
      setOlder(null);
      onChanged(made);
      say(noteMadeCurrent(made.name, made.version, showing));
    } catch (e) {
      say(sentence(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const view = (n: number) => {
    setMenu(false);
    setOlder(n === file.version ? null : { file: file.id, version: n });
  };

  const togglePanel = useCallback((which: Exclude<Panel, "none">) => {
    setWrite({ file: "", n: 0 });
    setPanel((was) => {
      const next = was === which ? "none" : which;
      keep("panel", next);
      return next;
    });
  }, []);
  /** C: the Comments panel, with the caret in its composer. */
  const writeComment = useCallback(() => {
    keep("panel", "comments");
    setPanel("comments");
    setWrite((was) => ({ file: fileRef.current.id, n: was.n + 1 }));
  }, []);

  // The files beside this one: their previews are fetched ahead.
  useEffect(() => {
    for (const by of [1, -1]) {
      const beside = files[index + by];
      if (!beside || beside.thumb.state !== "made" || beside.view === "none" || beside.view === "pdf") continue;
      void drive
        .preview(root, beside.space, beside.id, beside.version)
        .then((url) => {
          // Decoded now, so it is there the moment it is asked for.
          if (url) new Image().src = url;
        })
        .catch(() => {});
    }
    // The neighbours are named by where this file is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drive, root, file.id, files.length]);

  /* ---------- Keys, focus ---------- */

  // Esc and Back go to the folder; a menu open over the viewer goes first
  // (dismiss.ts: only the top layer answers).
  useDismiss(onClose);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(() => setMenu(false), menuRef, menu);

  // The viewer takes the keys while it is open, and gives them back as it
  // found them.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    rootRef.current?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  const keyState = useRef({ go, togglePanel, writeComment });
  keyState.current = { go, togglePanel, writeComment };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = rootRef.current;
      const target = e.target as HTMLElement | null;
      if (!el || !target || e.isComposing) return;
      // Something laid over the viewer (a question, the share dialog) has
      // the keys while focus is in it.
      const mine = el.contains(target) || target === document.body || target === document.documentElement;
      if (!mine) return;
      // Esc is the top layer's to answer, whichever it is.
      if (e.key === "Escape") return;
      const typing =
        target.isContentEditable ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "range");
      const mod = e.metaKey || e.ctrlKey;
      const take = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (typing) {
        // A field keeps its keys; ⌘F still goes to the stage's find.
        if (mod && e.key.toLowerCase() === "f" && stageKeys.current?.(e)) take();
        return;
      }
      if (e.key === "Tab") {
        // Focus goes round inside the viewer, never to what lies under it.
        const stops = [...el.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], iframe, [tabindex]")].filter(
          (node) => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled && node.getClientRects().length > 0,
        );
        if (stops.length === 0) return take();
        const i = stops.indexOf(document.activeElement as HTMLElement);
        const last = stops.length - 1;
        if (e.shiftKey ? i <= 0 : i === last || i < 0) {
          take();
          stops[e.shiftKey ? last : 0].focus();
        } else e.stopPropagation();
        return;
      }
      if (stageKeys.current?.(e)) return take();
      if (mod) {
        // The app's own find and zoom are the document's: not while a file is open.
        if (["f", "+", "=", "-", "0"].includes(e.key.toLowerCase())) take();
        return;
      }
      if (e.altKey) return;
      if (e.key === "ArrowRight") keyState.current.go(1);
      else if (e.key === "ArrowLeft") keyState.current.go(-1);
      else if (e.key.toLowerCase() === "i") keyState.current.togglePanel("details");
      else if (e.key.toLowerCase() === "c") keyState.current.writeComment();
      else {
        // Not the viewer's, and nobody else's while it is open. Enter and
        // Space still press the button they are on.
        e.stopPropagation();
        return;
      }
      take();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  /* ---------- Drawn ---------- */

  const stageProps: StageProps | null =
    shownThumb !== undefined && shownSize !== undefined
      ? { root, file, at, thumb: shownThumb, size: shownSize, keys: stageKeys, onShown, onCant }
      : null;
  const cannot = cant && cant.key === stageKey ? cant.why : null;

  let stage: React.ReactNode;
  if (!stageProps) {
    // An older version's row is still being read, or could not be.
    stage =
      versions?.error ? (
        <div className="dv-fill">
          <StageSays text={versions.error} onRetry={() => void readVersions()} />
        </div>
      ) : (
        <div className="dv-fill">
          <Arriving arriving={null} />
        </div>
      );
  } else if (cannot || file.view === "none") {
    stage = (
      <NoneCard
        {...stageProps}
        mac={mac}
        words={
          cannot === "play"
            ? cantPlay(file.name, mac, file.kind === "audio")
            : cannot === "locked"
              ? cantUnlock(file.name, mac)
              : cannot === "damaged"
                ? cantRead(file.name, mac)
                : cannot === "preview"
                  ? cantPreview(file.name, mac)
                  : cantShow(file.kind, file.type, mac)
        }
        onDownload={() => void download()}
        onOpen={() => void openInApp()}
      />
    );
  } else if (file.view === "pdf") {
    stage = <DriveViewerPdf key={stageKey} {...stageProps} onInset={setInset} startPage={page} />;
  } else if (file.view === "video") {
    stage = <DriveViewerVideo key={stageKey} {...stageProps} />;
  } else if (file.view === "audio") {
    stage = <DriveViewerAudio key={stageKey} {...stageProps} />;
  } else if (file.view === "html") {
    stage = <DriveViewerHtml key={stageKey} {...stageProps} />;
  } else {
    stage = <DriveViewerImage key={stageKey} {...stageProps} previewOnly={file.view === "preview"} />;
  }

  const banner = isOlder ? (
    <div className="dv-banner" role="status">
      <span>{olderNote(showing, olderRow ? names.name(olderRow.by) : null)}</span>
      <button type="button" className="dv-btn" onClick={() => view(file.version)}>
        {backToVersion(file.version)}
      </button>
      <button type="button" className="dv-btn is-primary" disabled={busy} onClick={() => void makeCurrent()}>
        {MAKE_CURRENT}
      </button>
    </div>
  ) : file.view === "preview" && !cannot ? (
    <div className="dv-banner" role="status">
      <span>{previewNote(file.name)}</span>
    </div>
  ) : null;

  return (
    <div ref={rootRef} className="dv" role="dialog" aria-modal="true" aria-label={file.name} tabIndex={-1}>
      <header className={`dv-bar${backend.windows ? " clears-window-buttons" : ""}`} onMouseDown={dragWindowFromGap}>
        <button type="button" className="dv-btn is-ghost dv-back" aria-label={backTo(folderName)} onClick={onClose}>
          <Ic name="back" />
          <span>{folderName}</span>
        </button>
        <span className="dv-bar-rule" aria-hidden />
        <div className="dv-title" onMouseDown={dragWindowFromGap}>
          <strong className="dv-name" title={file.name}>
            {file.name}
          </strong>
          <div className="dv-versions" ref={menuRef}>
            <button
              type="button"
              className="dv-btn is-ghost dv-version"
              aria-label={`${VERSIONS}: ${versionLabel(showing)}`}
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((was) => !was)}
            >
              {versionLabel(showing)}
              <Ic name="down" />
            </button>
            {menu && (
              <div className="dv-menu" role="menu" aria-label={VERSIONS}>
                {!versions && <div className="dv-menu-note">{DRIVE_LOADING}</div>}
                {versions?.error && <div className="dv-menu-note is-error">{versions.error}</div>}
                {versions?.versions.map((v) => (
                  <div key={v.id} className="dv-menu-item">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={v.version === showing}
                      className={`dv-menu-row${v.version === showing ? " is-on" : ""}`}
                      onClick={() => view(v.version)}
                    >
                      <span className="dv-av" aria-hidden>
                        {v.version}
                      </span>
                      <span className="dv-menu-words">
                        <span className="dv-menu-by">{versionLine(names.name(v.by), v.at)}</span>
                        <span className="dv-menu-size">
                          {sizeWords(v.size)}
                          {v.madeFrom !== undefined && ` · ${versionFrom(v.madeFrom)}`}
                        </span>
                      </span>
                      {v.version === file.version && <span className="dv-pill">{CURRENT}</span>}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="dv-btn is-ghost is-icon dv-menu-link"
                      aria-label={copyVersionLink(v.version)}
                      title={copyVersionLink(v.version)}
                      onClick={() => {
                        setMenu(false);
                        void driveStore.copyLink(file, v.version);
                      }}
                    >
                      <Ic name="link" />
                    </button>
                  </div>
                ))}
                {versions && versions.next !== undefined && !versions.error && (
                  <button type="button" className="dv-menu-row is-more" onClick={() => void readVersions(versions.next)}>
                    {MORE_VERSIONS}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <span className="dv-count">{positionWords(index + 1, files.length)}</span>
        <button type="button" className="dv-btn" data-testid="dv-copy-link" onClick={() => void driveStore.copyLink(file)}>
          <Ic name="link" />
          {COPY_LINK}
        </button>
        <button type="button" className="dv-btn is-icon" aria-label={DOWNLOAD} title={DOWNLOAD} onClick={() => void download()}>
          <Ic name="download" />
        </button>
        {mac && (
          <button type="button" className="dv-btn" onClick={() => void openInApp()}>
            {OPEN}
          </button>
        )}
        <div className="dv-seg" role="group" aria-label={SIDE_PANEL}>
          <button
            type="button"
            className={panel === "comments" ? "is-on" : ""}
            aria-pressed={panel === "comments"}
            aria-label={commentsOpen(file.threads ?? 0)}
            data-testid="dv-comments"
            onClick={() => togglePanel("comments")}
          >
            <Ic name="comments" />
            {COMMENTS}
            {file.threads !== undefined && file.threads > 0 && (
              <span className="dv-seg-count" data-testid="dv-comments-count">
                {file.threads}
              </span>
            )}
          </button>
          <button type="button" className={panel === "details" ? "is-on" : ""} aria-pressed={panel === "details"} onClick={() => togglePanel("details")}>
            <Ic name="details" />
            {DETAILS}
          </button>
        </div>
      </header>

      <div className="dv-body">
        <section className="dv-stage" aria-label={file.name}>
          {stage}
          {banner}
          {files.length > 1 && (
            <>
              <button type="button" className="dv-nav is-prev" style={{ left: 12 + inset }} aria-label={PREVIOUS_FILE} title={PREVIOUS_FILE} onClick={() => go(-1)}>
                <Ic name="back" />
              </button>
              <button type="button" className="dv-nav is-next" aria-label={NEXT_FILE} title={NEXT_FILE} onClick={() => go(1)}>
                <Ic name="forward" />
              </button>
            </>
          )}
          {note && (
            <div className={`dv-note is-${note.tone}`} role={note.tone === "error" ? "alert" : "status"}>
              {note.tone === "busy" && <span className="dv-ring is-turning" aria-hidden />}
              {note.text}
            </div>
          )}
        </section>

        {panel === "comments" && (
          <aside className="dv-panel is-comments" aria-label={COMMENTS}>
            <DriveComments
              root={root}
              file={file}
              meId={meId}
              names={names}
              write={write.file === file.id ? write.n : 0}
              mention={mentioned === file.id}
              onViewVersion={view}
              onChanged={onChanged}
            />
          </aside>
        )}
        {panel === "details" && (
          <aside className="dv-panel" aria-label={DETAILS}>
            <DriveDetails
              root={root}
              file={file}
              meId={meId}
              inGrid={false}
              showing={showing}
              onViewVersion={view}
              onChanged={onChanged}
              onDeleted={onDeleted}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

/* ---------- What cannot be shown here ---------- */

/** The file's card: its thumbnail or icon, name, kind and size, one
 *  sentence, Download, and on the Mac Open as the main button. */
function NoneCard({
  root,
  file,
  at,
  thumb,
  size,
  mac,
  words,
  onShown,
  onDownload,
  onOpen,
}: StageProps & { mac: boolean; words: string; onDownload: () => void; onOpen: () => void }) {
  // Opened is seen: the card is all there is to show of it.
  useEffect(() => {
    onShown();
  }, [onShown, at.file, at.version]);
  return (
    <div className="dv-fill">
      <div className="dv-none">
        <DriveThumb root={root} file={file} version={at.version} thumb={thumb} />
        <div>
          <div className="dv-none-name">{file.name}</div>
          <div className="dv-none-kind">{kindLine(file.kind, file.type, size)}</div>
        </div>
        <p>{words}</p>
        <div className="dv-none-acts">
          {mac && (
            <button type="button" className="dv-btn is-primary is-tall" onClick={onOpen}>
              {OPEN}
            </button>
          )}
          <button type="button" className={`dv-btn is-tall${mac ? "" : " is-primary"}`} onClick={onDownload}>
            <Ic name="download" />
            {DOWNLOAD}
          </button>
        </div>
      </div>
    </div>
  );
}
