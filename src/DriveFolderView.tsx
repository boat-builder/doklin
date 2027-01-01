// What is in a folder, as a grid of tiles or a list (docs/drive.md,
// *What the apps show*): folders first, then files by name. A tile shows
// the thumbnail or the icon with the extension, the name and "v5 · 24 KB";
// a file with a version its reader has not opened a dot before its name; a
// shared folder or file the people mark. The list has a Tags column: a
// file's tags as their values, in the list's order. A tile shows none.
//
// What a filter found is shown the same way, flat (DriveView.tsx): each
// file then says its place, under its name.
//
// One list box whatever the view: the folder beside it (DriveView.tsx) holds
// the selection and answers the keys, and finds what is under a drag by the
// `data-drive-*` attributes written here.

import { todayHere } from "./docDates";
import { shownPerson } from "./docPeople";
import type { DriveCrumb, DriveFile, DriveFolder, DriveShare, DriveUploadJob } from "./drive";
import { unseen } from "./drive";
import { DriveIcon, DriveThumb } from "./DriveIcons";
import type { DriveNames } from "./drivePeople";
import { intoAttr } from "./DriveSidebar";
import { fractionOf } from "./DriveUploads";
import {
  COLUMNS,
  FOLDER_KIND,
  SHARED_MARK,
  UNSEEN_MARK,
  dropToVersion,
  fileMeta,
  sharedBy,
  sharedWith,
  sizeWords,
  uploadingMeta,
  versionMark,
  whenWords,
} from "./driveWords";
import { tagShown, type TagDef } from "./tags";

/** A file's tags as the list's column says them: their values, "Final ·
 *  Dec 20 · Maya Chen", and with their names for whoever points at it. */
function tagWords(file: DriveFile, list: TagDef[], names: DriveNames): { line: string; full: string } {
  const today = todayHere();
  const said = (file.tags ?? []).map((tag) => {
    const value = tag.person !== undefined ? shownPerson(tag.person, tag.value, names.mentioned).name : tagShown(list.find((d) => d.name === tag.name), tag, today);
    return { name: tag.name, value };
  });
  return { line: said.map((t) => t.value).join(" · "), full: said.map((t) => `${t.name}: ${t.value}`).join("\n") };
}

/** One thing a folder shows: a folder, a shared folder sitting in it, or a
 *  file (a shared file with its share). `found`: where a filter's file is,
 *  which is not the folder shown: the way down to it, and in words. */
export type DriveItem =
  | { key: string; type: "folder"; name: string; space: string; folder: DriveFolder }
  | { key: string; type: "share"; name: string; share: DriveShare }
  | { key: string; type: "file"; name: string; file: DriveFile; share?: DriveShare; found?: { trail: DriveCrumb[]; place: string } };

export const itemId = (key: string): string => `drive-item-${key}`;

export type DriveFolderViewProps = {
  root: string;
  view: "grid" | "list";
  /** Shared with me: who shared each, in place of the list's columns. */
  shared?: boolean;
  label: string;
  items: DriveItem[];
  /** New files on their way into this folder: tiles of their own. */
  arriving: DriveUploadJob[];
  /** New versions on their way, by the file's id. */
  uploading: Record<string, DriveUploadJob>;
  selected: Set<string>;
  /** The one the keys move from. */
  cursor: string | null;
  /** The file a dragged file is over: its tile says "Drop to add version 6". */
  dropFile: string | null;
  /** What is being moved, by key. */
  moving: Set<string> | null;
  names: DriveNames;
  /** The workspace's tags: how a date tag's day and a person tag's person
   *  are said in the Tags column. */
  tags?: TagDef[];
  onPress: (item: DriveItem, e: React.MouseEvent) => void;
  onOpen: (item: DriveItem) => void;
  onMenu: (item: DriveItem, e: React.MouseEvent) => void;
  onGrab: (item: DriveItem, e: React.PointerEvent) => void;
};

const into = (item: DriveItem): string | undefined =>
  item.type === "folder" ? intoAttr(item.space, item.folder.id) : item.type === "share" ? intoAttr(item.share.id, "") : undefined;

export default function DriveFolderView(props: DriveFolderViewProps) {
  const { root, view, shared = false, label, items, arriving, uploading, selected, cursor, dropFile, moving, names, tags = [] } = props;

  const common = (item: DriveItem) => ({
    id: itemId(item.key),
    role: "option" as const,
    "aria-selected": selected.has(item.key),
    "data-drive-key": item.key,
    "data-drive-file": item.type === "file" ? item.file.id : undefined,
    "data-drive-into": into(item),
    "data-testid": `drive-item-${item.name}`,
    onClick: (e: React.MouseEvent) => props.onPress(item, e),
    onDoubleClick: () => props.onOpen(item),
    onContextMenu: (e: React.MouseEvent) => props.onMenu(item, e),
    onPointerDown: (e: React.PointerEvent) => props.onGrab(item, e),
  });
  const state = (item: DriveItem): string =>
    `${selected.has(item.key) ? " is-on" : ""}${cursor === item.key ? " is-cursor" : ""}${
      item.type === "file" && dropFile === item.file.id ? " is-drop" : ""
    }${moving?.has(item.key) ? " is-moving" : ""}`;

  const mark = (item: DriveItem) =>
    (item.type === "share" || (item.type === "file" && item.share)) && !shared ? (
      <DriveIcon name="people" label={SHARED_MARK} className="drive-shared-mark" />
    ) : null;

  const box = {
    role: "listbox" as const,
    "aria-label": label,
    "aria-multiselectable": true,
    "aria-activedescendant": cursor ? itemId(cursor) : undefined,
  };

  if (view === "grid" && !shared) {
    return (
      <div className="drive-grid" {...box} data-testid="drive-grid">
        {items.map((item) => {
          if (item.type !== "file") {
            return (
              <div key={item.key} className={`drive-tile${state(item)}`} {...common(item)}>
                <div className="drive-thumb is-folder">
                  <DriveIcon name="folder" size={40} className="is-thin" />
                </div>
                <div className="drive-tile-name">
                  <span className="drive-nm">{item.name}</span>
                  {mark(item)}
                </div>
                <div className="drive-muted drive-sm">{item.type === "share" ? sharedWith(item.share.people.length) : FOLDER_KIND}</div>
              </div>
            );
          }
          const file = item.file;
          const job = uploading[file.id];
          const dropping = dropFile === file.id;
          return (
            <div key={item.key} className={`drive-tile${state(item)}`} {...common(item)}>
              <DriveThumb root={root} file={file}>
                {dropping && <span className="drive-thumb-drop">{dropToVersion(file.version + 1)}</span>}
                {job && !dropping && (
                  <span className="drive-thumb-progress">
                    <span className="drive-bar is-over">
                      <i style={{ width: `${fractionOf(job) * 100}%` }} />
                    </span>
                  </span>
                )}
              </DriveThumb>
              <div className="drive-tile-name">
                {unseen(file) && <span className="drive-dot" role="img" aria-label={UNSEEN_MARK} />}
                <span className="drive-nm">{file.name}</span>
                {mark(item)}
              </div>
              <div className="drive-muted drive-sm drive-tile-meta" title={item.found?.place}>
                {job ? uploadingMeta(fractionOf(job)) : (item.found?.place ?? fileMeta(file.version, file.size))}
              </div>
            </div>
          );
        })}
        {arriving.map((job) => (
          <div key={job.id} className="drive-tile is-arriving" aria-disabled data-testid={`drive-arriving-${job.name}`}>
            <div className="drive-thumb">
              <span className="drive-thumb-icon">
                <DriveIcon name="file" size={28} className="is-thin" />
              </span>
              <span className="drive-thumb-progress">
                <span className="drive-bar">
                  <i style={{ width: `${fractionOf(job) * 100}%` }} />
                </span>
              </span>
            </div>
            <div className="drive-tile-name">
              <span className="drive-nm">{job.name}</span>
            </div>
            <div className="drive-muted drive-sm">{uploadingMeta(fractionOf(job))}</div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={`drive-list${shared ? " is-shared" : ""}`} data-testid="drive-list">
      {!shared && (
        <div className="drive-lrow is-head" aria-hidden>
          <span>{COLUMNS.name}</span>
          <span>{COLUMNS.tags}</span>
          <span>{COLUMNS.version}</span>
          <span>{COLUMNS.size}</span>
          <span>{COLUMNS.updated}</span>
          <span>{COLUMNS.by}</span>
        </div>
      )}
      <div {...box} className="drive-list-rows">
        {items.map((item) => {
          const file = item.type === "file" ? item.file : null;
          const job = file ? uploading[file.id] : undefined;
          const share = item.type === "share" ? item.share : item.type === "file" ? item.share : undefined;
          const place = item.type === "file" ? item.found?.place : undefined;
          const words = <span className="drive-nm">{file && dropFile === file.id ? dropToVersion(file.version + 1) : item.name}</span>;
          const name = (
            <span className="drive-lrow-name">
              {file ? <DriveThumb root={root} file={file} small /> : <DriveIcon name="folder" />}
              {file && unseen(file) && <span className="drive-dot" role="img" aria-label={UNSEEN_MARK} />}
              {place === undefined ? (
                words
              ) : (
                <span className="drive-lrow-words">
                  {words}
                  <span className="drive-muted drive-sm drive-nm" data-testid="drive-item-place">
                    {place}
                  </span>
                </span>
              )}
              {mark(item)}
            </span>
          );
          const tagged = file && !shared ? tagWords(file, tags, names) : null;
          return (
            <div key={item.key} className={`drive-lrow${state(item)}`} {...common(item)}>
              {name}
              {shared ? (
                <>
                  <span className="drive-t2 drive-nm">{share ? sharedBy(names.plain(share.by)) : ""}</span>
                  <span className="drive-muted">{file ? fileMeta(file.version, file.size) : ""}</span>
                </>
              ) : (
                <>
                  <span className="drive-t2 drive-nm" title={tagged?.full || undefined} data-testid="drive-item-tags">
                    {tagged?.line ?? ""}
                  </span>
                  <span className="drive-t2">{file ? versionMark(file.version) : ""}</span>
                  <span className="drive-t2">
                    {file ? (job ? uploadingMeta(fractionOf(job)) : sizeWords(file.size)) : item.type === "share" ? sharedWith(item.share.people.length) : ""}
                  </span>
                  <span className="drive-t2">{file ? whenWords(file.at) : ""}</span>
                  <span className="drive-t2 drive-nm">{file ? names.name(file.by) : ""}</span>
                </>
              )}
            </div>
          );
        })}
        {!shared &&
          arriving.map((job) => (
            <div key={job.id} className="drive-lrow is-arriving" aria-disabled>
              <span className="drive-lrow-name">
                <DriveIcon name="file" />
                <span className="drive-nm">{job.name}</span>
              </span>
              <span className="drive-t2">{uploadingMeta(fractionOf(job))}</span>
            </div>
          ))}
      </div>
    </div>
  );
}
