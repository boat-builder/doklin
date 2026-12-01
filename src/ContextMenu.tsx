// The app's right-click menu: a fixed-position list
// that closes on an outside click, Esc, or after running an item. The
// sidebar tree and a tab raise the same one, so "Version history…" reads
// identically wherever it is reached from.

import { Fragment, useRef } from "react";
import { useDismiss } from "./dismiss";

export type ContextMenuItem = {
  label: string;
  danger?: boolean;
  // Visible but inert (greyed out) — e.g. Paste with an empty clipboard.
  disabled?: boolean;
  onClick: () => void;
};

const ITEM_PX = 30;
const SEPARATOR_PX = 9;

export default function ContextMenu({
  x,
  y,
  groups,
  onClose,
}: {
  x: number;
  y: number;
  // The items, in groups a line apart. An empty group draws nothing, so a
  // caller can leave out what a target doesn't offer.
  groups: ContextMenuItem[][];
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useDismiss(onClose, menuRef);

  const shown = groups.filter((g) => g.length > 0);
  // Keep the menu on-screen when invoked near the bottom/right edges.
  const estHeight = shown.flat().length * ITEM_PX + (shown.length - 1) * SEPARATOR_PX + 12;
  const left = Math.min(x, window.innerWidth - 190);
  const top = Math.min(y, window.innerHeight - estHeight - 8);

  return (
    <div ref={menuRef} className="tree-context-menu" role="menu" style={{ left, top }}>
      {shown.map((group, i) => (
        <Fragment key={i}>
          {i > 0 && <div className="sidebar-menu-sep" role="separator" />}
          {group.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              className={`sidebar-menu-item ${item.danger ? "is-danger" : ""}`}
              disabled={item.disabled}
              onClick={() => {
                onClose();
                item.onClick();
              }}
            >
              {item.label}
            </button>
          ))}
        </Fragment>
      ))}
    </div>
  );
}
