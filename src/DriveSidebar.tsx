// The Drive's places, in the sidebar while the switch is on Drive: Library,
// each private library (a lock) and My files with their folders, then
// Shared with me while it holds something, and Recently deleted at the foot
// with its count (docs/drive-plan.md, *What the apps show*).
//
// A row is also somewhere to move to: a drag in the folder beside it finds
// the row under the pointer by `data-drive-into` (DriveView.tsx).

import { useMemo, useState } from "react";
import { DriveIcon, type DriveIconName } from "./DriveIcons";
import { driveStore, folderTrail, useDriveStore, type DriveSpot } from "./driveStore";
import type { DriveFolder, DrivePlace } from "./drive";
import { DRIVE_LOADING, NEEDS_WORKER, RECENTLY_DELETED, SHARED_WITH_ME } from "./driveWords";
import "./styles/drive.css";

/** What a move reads off a row: the section and the folder ("" its top). */
export const intoAttr = (space: string, folder: string): string => `${space}|${folder}`;

const SECTION_ICON: Record<DrivePlace["kind"], DriveIconName> = { library: "lib", team: "lock", private: "me" };
const SECTION_ORDER: Record<DrivePlace["kind"], number> = { library: 0, team: 1, private: 2 };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

export default function DriveSidebar() {
  const held = useDriveStore();
  // The folders folded open, by id. The way down to the folder shown is
  // open whatever this says.
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const spot = held.spot;

  const sections = useMemo(
    () => [...(held.places?.sections ?? [])].sort((a, b) => SECTION_ORDER[a.kind] - SECTION_ORDER[b.kind] || byName(a, b)),
    [held.places],
  );
  const onWay = useMemo(() => {
    if (spot.at !== "folder") return new Set<string>();
    return new Set(folderTrail(held, spot.space, spot.folder).map((f) => f.id));
  }, [held, spot]);

  if (held.status === "needs-worker") {
    return (
      <div className="drive-side" data-testid="drive-side">
        <p className="drive-side-note" data-testid="drive-needs-worker">
          {NEEDS_WORKER}
        </p>
      </div>
    );
  }
  if (!held.places) {
    return (
      <div className="drive-side" data-testid="drive-side">
        <p className="drive-side-note">{held.status === "failed" ? held.error : DRIVE_LOADING}</p>
      </div>
    );
  }

  const isAt = (to: DriveSpot): boolean =>
    to.at === "folder" && spot.at === "folder" && spot.space === to.space && spot.folder === to.folder;

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const folderRows = (space: string, all: DriveFolder[], parent: string, depth: number): React.ReactNode =>
    all
      .filter((f) => f.parent === parent)
      .sort(byName)
      .map((folder) => {
        const hasChildren = all.some((f) => f.parent === folder.id);
        const isOpen = open.has(folder.id) || onWay.has(folder.id);
        const to: DriveSpot = { at: "folder", space, folder: folder.id };
        return (
          <div key={folder.id} role="none">
            <div
              className={`drive-side-row${isAt(to) ? " is-on" : ""}`}
              style={{ paddingLeft: 8 + depth * 16 }}
              role="treeitem"
              aria-level={depth + 1}
              aria-selected={isAt(to)}
              aria-expanded={hasChildren ? isOpen : undefined}
              data-drive-into={intoAttr(space, folder.id)}
              data-testid={`drive-side-folder-${folder.id}`}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className={`drive-side-fold${isOpen ? " is-open" : ""}`}
                  aria-label={isOpen ? `Fold ${folder.name}` : `Unfold ${folder.name}`}
                  onClick={() => toggle(folder.id)}
                >
                  <DriveIcon name="chev" size={12} />
                </button>
              ) : (
                <span className="drive-side-fold" aria-hidden />
              )}
              <button type="button" className="drive-side-go" onClick={() => driveStore.go(to)}>
                <DriveIcon name="folder" />
                <span className="drive-side-name">{folder.name}</span>
              </button>
            </div>
            {hasChildren && isOpen && <div role="group">{folderRows(space, all, folder.id, depth + 1)}</div>}
          </div>
        );
      });

  const shared = held.places.shared;
  const deleted = held.deleted;

  return (
    <div className="drive-side" role="tree" aria-label="Drive" data-testid="drive-side">
      <div className="drive-side-places">
        {sections.map((section) => {
          const to: DriveSpot = { at: "folder", space: section.space, folder: "" };
          return (
            <div key={section.space} className="drive-side-section" role="none">
              <div
                className={`drive-side-row is-section${isAt(to) ? " is-on" : ""}`}
                role="treeitem"
                aria-level={1}
                aria-selected={isAt(to)}
                data-drive-into={intoAttr(section.space, "")}
                data-testid={`drive-side-section-${section.space || "library"}`}
              >
                <button type="button" className="drive-side-go" onClick={() => driveStore.go(to)}>
                  <DriveIcon name={SECTION_ICON[section.kind]} />
                  <span className="drive-side-name">{section.name}</span>
                </button>
              </div>
              <div role="group">{folderRows(section.space, held.folders[section.space] ?? [], "", 1)}</div>
            </div>
          );
        })}
        {shared.length > 0 && (
          <div className="drive-side-section" role="none">
            <div
              className={`drive-side-row is-section${spot.at === "shared" ? " is-on" : ""}`}
              role="treeitem"
              aria-level={1}
              aria-selected={spot.at === "shared"}
              data-testid="drive-side-shared"
            >
              <button type="button" className="drive-side-go" onClick={() => driveStore.go({ at: "shared" })}>
                <DriveIcon name="people" />
                <span className="drive-side-name">{SHARED_WITH_ME}</span>
              </button>
            </div>
          </div>
        )}
      </div>
      <div
        className={`drive-side-row is-section is-foot${spot.at === "deleted" ? " is-on" : ""}`}
        role="treeitem"
        aria-level={1}
        aria-selected={spot.at === "deleted"}
        data-testid="drive-side-deleted"
      >
        <button type="button" className="drive-side-go" onClick={() => driveStore.go({ at: "deleted" })}>
          <DriveIcon name="trash" />
          <span className="drive-side-name">{RECENTLY_DELETED}</span>
          {deleted && deleted.count > 0 && (
            <span className="drive-side-count" data-testid="drive-side-deleted-count">
              {deleted.count}
              {deleted.more ? "+" : ""}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
