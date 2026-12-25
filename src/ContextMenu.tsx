// The app's right-click menu: a fixed-position list
// that closes on an outside click, Esc, or after running an item. The
// sidebar tree and a tab raise the same one, so "Version history…" reads
// identically wherever it is reached from. A table's menus are this one
// too (TableMenu.tsx), which is what the keys beside a label, the second
// menu an item opens, the row of choices and a panel of the caller's own
// are for.

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useDismiss } from "./dismiss";

/** One of the choices an item offers in a row, the current one marked. */
export type ContextMenuChoice = { label: string; icon: ReactNode; chosen: boolean; onClick: () => void };

export type ContextMenuItem = {
  label: string;
  danger?: boolean;
  // Visible but inert (greyed out) — e.g. Paste with an empty clipboard.
  disabled?: boolean;
  // The keys that do the same, written beside the label.
  keys?: string;
  // What the item does. One with `more` or `choices` does nothing itself.
  onClick?: () => void;
  // A second menu the item opens beside itself.
  more?: ContextMenuItem[];
  // A row of choices beside the label (a column's alignment).
  choices?: ContextMenuChoice[];
  // What the item opens beside itself in place of a second menu, drawn by
  // the caller (a table's colours). `run` wraps what a press in it does, as
  // an item's press is wrapped: the menu closes, then it is done.
  panel?: (run: Run) => ReactNode;
  // The panel is open now, or no longer.
  onPanel?: (open: boolean) => void;
};

// How near a window's edge a menu may come.
const EDGE = 8;

// A menu never takes the focus from where the person was: what an item does
// is done there (a table's menu acts on the editor's selection).
const keepFocus = (e: MouseEvent) => e.preventDefault();

const CHEVRON = (
  <svg className="sidebar-menu-chevron" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M5.5 3.5L9 7l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export type Run = (act: () => void) => () => void;

export default function ContextMenu({
  x,
  y,
  groups,
  onClose,
  trigger,
  fromRight = false,
}: {
  x: number;
  y: number;
  // `x` is where its right edge goes: a menu under a button at the end of a
  // row.
  fromRight?: boolean;
  // The items, in groups a line apart. An empty group draws nothing, so a
  // caller can leave out what a target doesn't offer.
  groups: ContextMenuItem[][];
  onClose: () => void;
  // The button that opens and closes the menu: a press on it is its own.
  trigger?: RefObject<HTMLElement | null>;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useDismiss(onClose, menuRef, true, trigger ?? null);

  // Placed before the first paint, from the size it turned out to have: on
  // screen when asked for near the window's bottom or right edge.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const left = fromRight ? x - menu.offsetWidth : x;
    menu.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - menu.offsetWidth - EDGE))}px`;
    menu.style.top = `${Math.max(EDGE, Math.min(y, window.innerHeight - menu.offsetHeight - EDGE))}px`;
  }, [x, y, fromRight]);

  const run: Run = (act) => () => {
    onClose();
    act();
  };

  return (
    <div ref={menuRef} className="tree-context-menu" role="menu">
      <Groups groups={groups} run={run} />
    </div>
  );
}

function Groups({ groups, run }: { groups: ContextMenuItem[][]; run: Run }) {
  const shown = groups.filter((g) => g.length > 0);
  return (
    <>
      {shown.map((group, i) => (
        <Fragment key={i}>
          {i > 0 && <div className="sidebar-menu-sep" role="separator" />}
          {group.map((item) => (
            <Item key={item.label} item={item} run={run} />
          ))}
        </Fragment>
      ))}
    </>
  );
}

function Item({ item, run }: { item: ContextMenuItem; run: Run }) {
  const [open, setOpen] = useState(false);
  const onPanel = item.onPanel;

  // Told while its panel is open, and when that ends however it ends.
  useEffect(() => {
    if (!open || !onPanel) return;
    onPanel(true);
    return () => onPanel(false);
  }, [open, onPanel]);

  if (item.choices) {
    return (
      <div className="sidebar-menu-choices" role="group" aria-label={item.label}>
        <span>{item.label}</span>
        <span className="sidebar-menu-choice-row">
          {item.choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              className="sidebar-menu-choice"
              aria-label={choice.label}
              aria-pressed={choice.chosen}
              disabled={item.disabled}
              onMouseDown={keepFocus}
              onClick={run(choice.onClick)}
            >
              {choice.icon}
            </button>
          ))}
        </span>
      </div>
    );
  }

  if (item.more || item.panel) {
    return (
      <div className="sidebar-menu-more" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open}
          className="sidebar-menu-item has-aside"
          disabled={item.disabled}
          onMouseDown={keepFocus}
          onClick={() => setOpen(true)}
        >
          {item.label}
          {CHEVRON}
        </button>
        {open && (
          <Submenu>{item.panel ? item.panel(run) : <Groups groups={[item.more ?? []]} run={run} />}</Submenu>
        )}
      </div>
    );
  }

  return (
    <button
      role="menuitem"
      className={`sidebar-menu-item ${item.danger ? "is-danger" : ""}${item.keys ? " has-aside" : ""}`}
      disabled={item.disabled}
      onMouseDown={keepFocus}
      onClick={item.onClick && run(item.onClick)}
    >
      {item.label}
      {item.keys && <kbd className="sidebar-menu-keys">{item.keys}</kbd>}
    </button>
  );
}

// Beside its item; on the item's other side, or further up, where the
// window has no room.
function Submenu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const at = menu.getBoundingClientRect();
    if (at.right > window.innerWidth - EDGE) menu.classList.add("opens-left");
    const below = at.bottom - (window.innerHeight - EDGE);
    if (below > 0) menu.style.marginTop = `${-below}px`;
  }, []);

  return (
    <div ref={ref} className="tree-context-menu sidebar-submenu" role="menu">
      {children}
    </div>
  );
}
