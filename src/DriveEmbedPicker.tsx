// The picker that puts a file into a note without dragging (docs/drive-
// plan.md, *Files in notes*): opened at the caret by the slash menu's
// "Image, video or file", the block handle's + through that menu, and ⌘⇧U.
//
// - **Drive**: a search box, Recent (this device's own, driveLinks.ts),
//   then the sections and their folders, with thumbnails. Words typed search
//   the whole Drive (`Drive.search`, *Tags, descriptions and search*): its
//   files by name, description and tags, in place of the rows. Enter or a
//   click writes the file as the line says (a block on an empty line, a chip
//   in a sentence); ⌥ with either, or "Insert as link", always a chip.
// - **Upload**: "choose files…" or a drop; "Uploads to Library / Marketing",
//   the note's place as a drop's is (driveNoteUploads.ts), with Change.
//
// The search box holds the keys: ↑ ↓ move, Enter (or → with nothing typed)
// opens a folder, ← or ⌫ with nothing typed goes back up, Esc and a press
// outside close it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EditorView } from "@milkdown/kit/prose/view";
import { backend } from "./backend";
import { useDismiss } from "./dismiss";
import {
  extLabel,
  thumbSrc,
  type DriveCrumb,
  type DriveFile,
  type DriveFound,
  type DriveListing,
  type DrivePlaces,
  type DriveSource,
} from "./drive";
import { insertDriveFile } from "./driveEmbed";
import { notePlaceOf } from "./driveEmbedView";
import { DRIVE_ICON_PATHS, noteKindIcon, type DriveIconName } from "./driveIconPaths";
import { driveLinks } from "./driveLinks";
import { notePlaceWords, uploadIntoNote, type UploadPlace } from "./driveNoteUploads";
import {
  CHANGE,
  CHOOSE_FILES,
  DRIVE_LOADING,
  DROP_FILES_OR,
  INSERT_AS_LINK,
  NOTE_TAKES_FILES,
  PICKER_BROWSE,
  PICKER_EMPTY,
  PICKER_NO_DRIVE,
  PICKER_NO_MATCH,
  PICKER_RECENT,
  PICKER_SEARCH,
  PICKER_TITLE,
  SEARCHING,
  SHARED_WITH_ME,
  SWITCH_DRIVE,
  THIS_NOTES_FOLDER,
  UPLOAD,
  UPLOADS_TO,
  UPLOADS_TO_NOTE,
  UPLOAD_A_FILE,
  UPLOAD_HINT,
  UPLOAD_TO,
  fileMeta,
  foundCount,
  kindWords,
  pickerFootDrive,
  pickerFootUpload,
} from "./driveWords";
import { keys } from "./keys";

function Ic({ name, size = 16 }: { name: DriveIconName; size?: number }) {
  return (
    <svg className="drive-embed-ic" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d={DRIVE_ICON_PATHS[name]} />
    </svg>
  );
}

/** Where the Drive half is: the top, or a folder of a section. */
type Where = { space: string; folder: string; trail: DriveCrumb[]; section: string } | null;

type Row =
  | { type: "head"; key: string; text: string }
  | { type: "file"; key: string; file: DriveFile; place: string }
  | { type: "nav"; key: string; icon: DriveIconName; label: string; to: NonNullable<Where> };

const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** How long typing rests before the Drive is searched, as its other
 *  searches wait (DriveFilterBar.tsx, WorkspaceSearch.tsx). */
const SEARCH_DEBOUNCE_MS = 250;

/** Where a found file is, in words: its section, or Shared with me and what
 *  was shared, then the folders down to it ("Library / Brand / Logos"). */
function foundPlaceOf(found: DriveFound, places: DrivePlaces | null): string {
  const section = places?.sections.find((s) => s.space === found.space);
  const share = places?.shared.find((s) => s.id === found.space);
  const top = section ? [section.name] : share ? [SHARED_WITH_ME, ...(share.kind === "folder" ? [share.name] : [])] : [];
  return [...top, ...found.trail.map((step) => step.name)].join(" / ");
}

export default function DriveEmbedPicker({
  view,
  at,
  onClose,
  onNotice,
}: {
  view: EditorView;
  /** The caret, in the window: the picker opens under it. */
  at: { left: number; top: number; bottom: number };
  onClose: () => void;
  onNotice: (text: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  const drive = backend.drive;
  const home = driveLinks.home();
  const root = home?.root ?? "";
  const [tab, setTab] = useState<"drive" | "upload">("drive");
  const [where, setWhere] = useState<Where>(null);
  const [places, setPlaces] = useState<DrivePlaces | null>(null);
  const [listing, setListing] = useState<{ key: string; listing: DriveListing } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hot, setHot] = useState(0);
  const [, setTick] = useState(0);
  const [query, setQuery] = useState("");
  const words = query.trim();
  const [found, setFound] = useState<{ words: string; files: DriveFound[]; more: number } | { words: string; error: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useDismiss(() => onClose(), ref);

  // Under the caret; above it when the window has no room below.
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const below = at.bottom + 8;
    const top = below + box.offsetHeight > window.innerHeight - 8 ? Math.max(8, at.top - 8 - box.offsetHeight) : below;
    box.style.top = `${top}px`;
    box.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - box.offsetWidth - 8))}px`;
    (searchRef.current ?? box).focus();
  }, [at]);

  // What is known of a recent file changed.
  useEffect(() => driveLinks.subscribe(() => setTick((n) => n + 1)), []);

  useEffect(() => {
    if (!drive || !home) return;
    let live = true;
    drive.places(root).then(
      (got) => live && setPlaces(got),
      (e) => live && setError(sentence(e)),
    );
    return () => {
      live = false;
    };
  }, [drive, home, root]);

  const whereKey = where ? `${where.space}|${where.folder}` : "";
  useEffect(() => {
    if (!drive || !where) return;
    let live = true;
    setError(null);
    drive.list(root, where.space, where.folder).then(
      (got) => live && setListing({ key: whereKey, listing: got }),
      (e) => live && setError(sentence(e)),
    );
    return () => {
      live = false;
    };
    // `where` is named by its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drive, root, whereKey]);

  // The words typed, once they rest: the whole Drive searched for them.
  useEffect(() => {
    setHot(0);
    if (!drive || !home || words === "") return setFound(null);
    let live = true;
    const handle = window.setTimeout(() => {
      drive.search(root, { q: words }).then(
        (answer) => live && setFound({ words, files: answer.files, more: answer.more }),
        (e) => live && setFound({ words, error: sentence(e) }),
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
  }, [drive, home, root, words]);

  // What driveLinks knows of the recent files, as it learns it.
  const [known, setKnown] = useState(0);
  useEffect(() => driveLinks.subscribe(() => setKnown((n) => n + 1)), []);

  const rows = useMemo<Row[]>(() => {
    if (words !== "") {
      if (!found || found.words !== words || "error" in found || found.files.length === 0) return [];
      return [
        { type: "head", key: "h:found", text: foundCount(found.files.length, found.more) },
        ...found.files.map((file): Row => ({ type: "file", key: `q:${file.id}`, file, place: foundPlaceOf(file, places) })),
      ];
    }
    if (!where) {
      const recent = driveLinks.recent().flatMap((target): Row[] => {
        const linked = driveLinks.want(target);
        return linked.state === "found" ? [{ type: "file", key: `r:${linked.file.id}`, file: linked.file, place: linked.place }] : [];
      });
      const sections = (places?.sections ?? []).map(
        (s): Row => ({
          type: "nav",
          key: `s:${s.space}`,
          icon: s.kind === "library" ? "lib" : s.kind === "private" ? "me" : "lock",
          label: s.name,
          to: { space: s.space, folder: "", trail: [], section: s.name },
        }),
      );
      return [
        ...(recent.length > 0 ? [{ type: "head", key: "h:recent", text: PICKER_RECENT } as Row, ...recent] : []),
        ...(sections.length > 0 ? [{ type: "head", key: "h:browse", text: PICKER_BROWSE } as Row, ...sections] : []),
      ];
    }
    const shown = listing?.key === whereKey ? listing.listing : null;
    if (!shown) return [];
    const place = [where.section, ...where.trail.map((t) => t.name)].join(" / ");
    return [
      ...shown.folders.map(
        (f): Row => ({
          type: "nav",
          key: `f:${f.id}`,
          icon: "folder",
          label: f.name,
          to: { space: where.space, folder: f.id, trail: [...where.trail, { id: f.id, name: f.name }], section: where.section },
        }),
      ),
      ...shown.files.map((file): Row => ({ type: "file", key: `d:${file.id}`, file, place })),
    ];
    // `known` stands for what driveLinks knows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [where, whereKey, places, listing, known, words, found]);

  const picks = useMemo(() => rows.flatMap((row, i) => (row.type === "head" ? [] : [i])), [rows]);
  const hotRow = rows[picks[Math.min(hot, picks.length - 1)] ?? -1];

  const go = (to: Where) => {
    setWhere(to);
    setHot(0);
  };

  const insert = useCallback(
    async (file: DriveFile, place: string, asLink: boolean) => {
      if (!drive) return;
      try {
        const url = await drive.copyLink(root, file.space, file.id);
        driveLinks.saw(file, place);
        onClose();
        insertDriveFile(view, view.state.selection.from, { url, name: file.name }, asLink ? "link" : "auto");
        view.focus();
      } catch (e) {
        onNotice(sentence(e));
      }
    },
    [drive, root, view, onClose, onNotice],
  );

  /* ---------- Upload ---------- */

  const note = notePlaceOf(view);
  const [own, setOwn] = useState<{ words: string } | { error: string } | null>(null);
  const [dest, setDest] = useState<UploadPlace | null>(null);
  const [changing, setChanging] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    let live = true;
    notePlaceWords(note).then(
      (words) => live && setOwn({ words }),
      (e) => live && setOwn({ error: sentence(e) }),
    );
    return () => {
      live = false;
    };
    // The note's place does not change while the picker is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const upload = useCallback(
    (sources: DriveSource[]) => {
      onClose();
      view.focus();
      void uploadIntoNote(view, view.state.selection.from, sources, note, dest ? { to: dest } : {}).catch((e) => onNotice(sentence(e)));
    },
    [view, note, dest, onClose, onNotice],
  );

  const choose = async () => {
    const sources = await drive?.pickFiles();
    if (sources && sources.length > 0) upload(sources);
  };

  // Files carried over the window: dropped on the picker's Upload half
  // they are uploaded.
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  useEffect(() => {
    if (!drive || tab !== "upload") return;
    const inside = (x: number, y: number) => {
      const r = dropRef.current?.getBoundingClientRect();
      return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    return drive.onDrag((drag) => {
      if (drag.type === "leave") return setOver(false);
      const on = inside(drag.x, drag.y);
      if (drag.type === "over") return setOver(on);
      setOver(false);
      if (!on) return;
      if (drag.sources.length > 0) uploadRef.current(drag.sources);
      else if (drag.folders > 0) onNotice(NOTE_TAKES_FILES);
    });
  }, [drive, tab, onNotice]);

  /* ---------- Keys ---------- */

  const onKeyDown = (e: React.KeyboardEvent) => {
    // What is typed is the search box's own to edit.
    const typing = e.target instanceof HTMLInputElement && e.target.value !== "";
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      view.focus();
      return;
    }
    if (tab !== "drive") return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (picks.length > 0) setHot((h) => (Math.min(h, picks.length - 1) + (e.key === "ArrowDown" ? 1 : -1) + picks.length) % picks.length);
    } else if (e.key === "Enter" || (e.key === "ArrowRight" && !typing && hotRow?.type === "nav")) {
      e.preventDefault();
      if (hotRow?.type === "nav") go(hotRow.to);
      else if (hotRow?.type === "file") void insert(hotRow.file, hotRow.place, e.altKey);
    } else if ((e.key === "ArrowLeft" || e.key === "Backspace") && !typing && where) {
      e.preventDefault();
      const trail = where.trail.slice(0, -1);
      go(where.trail.length === 0 ? null : { ...where, trail, folder: trail[trail.length - 1]?.id ?? "" });
    }
  };

  // The row the keys are on stays in sight.
  useEffect(() => {
    ref.current?.querySelector(".drive-pick-row.is-on")?.scrollIntoView({ block: "nearest" });
  }, [hot, rows]);

  const searching = words !== "";
  const searchedNow = found !== null && found.words === words ? found : null;
  const searchError = searchedNow && "error" in searchedNow ? searchedNow.error : null;
  const loading = searching ? searchedNow === null : where !== null && listing?.key !== whereKey && error === null;
  const empty = !searching && !loading && error === null && rows.length === 0;
  const noMatch = searching && searchedNow !== null && searchError === null && rows.length === 0;
  const open = keys("⌘⇧U");

  return (
    <div
      ref={ref}
      className="drive-pick"
      role="dialog"
      aria-label={PICKER_TITLE}
      tabIndex={-1}
      data-drive-picker=""
      data-testid="drive-picker"
      onKeyDown={onKeyDown}
    >
      <div className="drive-pick-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "drive"} className={`drive-pick-tab${tab === "drive" ? " is-on" : ""}`} onClick={() => setTab("drive")}>
          <Ic name="drive" />
          {SWITCH_DRIVE}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "upload"}
          className={`drive-pick-tab${tab === "upload" ? " is-on" : ""}`}
          data-testid="drive-picker-upload"
          onClick={() => setTab("upload")}
        >
          <Ic name="up" />
          {UPLOAD}
        </button>
        <span className="drive-pick-kbd">Esc</span>
      </div>

      {tab === "drive" ? (
        <>
          <label className="drive-pick-search">
            <Ic name="search" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              placeholder={PICKER_SEARCH}
              aria-label={PICKER_SEARCH}
              spellCheck={false}
              autoComplete="off"
              data-testid="drive-picker-search"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="drive-pick-list">
            {where && !searching && (
              <div className="drive-pick-crumbs">
                <button type="button" onClick={() => go(null)}>
                  {SWITCH_DRIVE}
                </button>
                <Ic name="chev" />
                {[{ id: "", name: where.section }, ...where.trail].map((crumb, i, all) =>
                  i === all.length - 1 ? (
                    <strong key={crumb.id}>{crumb.name}</strong>
                  ) : (
                    <span key={crumb.id} className="drive-pick-crumb">
                      <button type="button" onClick={() => go({ ...where, folder: crumb.id, trail: where.trail.slice(0, i) })}>
                        {crumb.name}
                      </button>
                      <Ic name="chev" />
                    </span>
                  ),
                )}
              </div>
            )}
            {rows.map((row, i) => {
              if (row.type === "head") {
                return (
                  <div key={row.key} className="drive-pick-label">
                    {row.text}
                  </div>
                );
              }
              const on = hotRow === row;
              const hover = () => setHot(picks.indexOf(i));
              if (row.type === "nav") {
                return (
                  <div key={row.key} className={`drive-pick-row is-nav${on ? " is-on" : ""}`} onMouseMove={hover}>
                    <button type="button" className="drive-pick-main" onClick={() => go(row.to)}>
                      <span className="drive-pick-navic">
                        <Ic name={row.icon} />
                      </span>
                      <span className="drive-pick-name">{row.label}</span>
                      <Ic name="chev" />
                    </button>
                  </div>
                );
              }
              const { file } = row;
              const picture = thumbSrc(file.thumb);
              return (
                <div key={row.key} className={`drive-pick-row${on ? " is-on" : ""}`} onMouseMove={hover} data-testid={`drive-picker-file-${file.name}`}>
                  <button type="button" className="drive-pick-main" onClick={(e) => void insert(file, row.place, e.altKey)}>
                    {picture ? (
                      <span className="drive-pick-thumb">
                        <img src={picture} alt="" draggable={false} />
                        {file.kind === "video" && (
                          <span className="drive-pick-play">
                            <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden>
                              <path d="M5 3l8 5-8 5z" fill="currentColor" />
                            </svg>
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className={`drive-embed-tile k-${file.kind}`}>
                        <Ic name={noteKindIcon(file.kind)} size={15} />
                        <span className="drive-embed-ext">{extLabel(file)}</span>
                      </span>
                    )}
                    <span className="drive-pick-words">
                      <span className="drive-pick-name">{file.name}</span>
                      <span className="drive-pick-meta">
                        {kindWords(file.kind, file.type)} · {fileMeta(file.version, file.size)}
                        {where && !searching ? "" : row.place ? ` · ${row.place}` : ""}
                      </span>
                    </span>
                  </button>
                  <span className="drive-pick-acts">
                    <button type="button" className="drive-embed-btn is-ghost" onClick={() => void insert(file, row.place, true)}>
                      {INSERT_AS_LINK}
                    </button>
                    <span className="drive-pick-kbd">↵</span>
                  </span>
                </div>
              );
            })}
            {loading && <div className="drive-pick-empty">{searching ? SEARCHING : DRIVE_LOADING}</div>}
            {noMatch && <div className="drive-pick-empty">{PICKER_NO_MATCH}</div>}
            {(searching ? searchError : error) !== null && (
              <div className="drive-pick-empty" role="alert">
                {searching ? searchError : error}
              </div>
            )}
            {empty && (
              <div className="drive-pick-empty">
                <span>{!home || (places !== null && places.sections.length === 0) ? PICKER_NO_DRIVE : where ? PICKER_EMPTY : DRIVE_LOADING}</span>
                {where && (
                  <button type="button" className="drive-embed-btn" onClick={() => setTab("upload")}>
                    <Ic name="up" />
                    {UPLOAD_A_FILE}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="drive-pick-foot">{pickerFootDrive(open, keys("⌥"))}</div>
        </>
      ) : (
        <>
          <div className="drive-pick-upload">
            <div ref={dropRef} className={`drive-pick-drop${over ? " is-over" : ""}`}>
              <span className="drive-pick-upicon">
                <Ic name="up" size={20} />
              </span>
              <div className="drive-pick-droptitle">
                {DROP_FILES_OR}{" "}
                <button type="button" className="drive-pick-link" data-testid="drive-picker-choose" onClick={() => void choose()}>
                  {CHOOSE_FILES}
                </button>
              </div>
              <div className="drive-pick-hint">{UPLOAD_HINT}</div>
            </div>
            <div className="drive-pick-dest">
              <Ic name="folder" />
              <span className="drive-pick-words">
                {own && "error" in own && !dest ? (
                  <span role="alert">{own.error}</span>
                ) : (
                  <>
                    <span>
                      {UPLOADS_TO} <strong>{dest ? dest.words : own && "words" in own ? own.words : "…"}</strong>
                    </span>
                    {!dest && <span className="drive-pick-meta">{UPLOADS_TO_NOTE}</span>}
                  </>
                )}
              </span>
              <button type="button" className="drive-embed-btn" aria-expanded={changing} onClick={() => setChanging((was) => !was)}>
                {CHANGE}
              </button>
              {changing && (
                <div className="drive-pick-dests" role="listbox" aria-label={UPLOAD_TO}>
                  <div className="drive-pick-label">{UPLOAD_TO}</div>
                  {own && "words" in own && (
                    <button
                      type="button"
                      role="option"
                      aria-selected={dest === null}
                      className="drive-pick-destrow"
                      onClick={() => {
                        setDest(null);
                        setChanging(false);
                      }}
                    >
                      <Ic name="folder" />
                      <span className="drive-pick-name">{own.words}</span>
                      <span className="drive-pick-meta">{THIS_NOTES_FOLDER}</span>
                      {dest === null && <Ic name="check" />}
                    </button>
                  )}
                  {(places?.sections ?? []).map((s) => {
                    const picked = dest !== null && dest.space === s.space && dest.folder === "";
                    return (
                      <button
                        key={s.space}
                        type="button"
                        role="option"
                        aria-selected={picked}
                        className="drive-pick-destrow"
                        onClick={() => {
                          setDest({ space: s.space, folder: "", words: s.name });
                          setChanging(false);
                        }}
                      >
                        <Ic name="folder" />
                        <span className="drive-pick-name">{s.name}</span>
                        {picked && <Ic name="check" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          <div className="drive-pick-foot">{pickerFootUpload(keys("⌘V"), open)}</div>
        </>
      )}
    </div>
  );
}
