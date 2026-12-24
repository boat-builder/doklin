import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useDismiss } from "./dismiss";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import { backend } from "./backend";
import { BoardIcon } from "./Board";
import { keys } from "./keys";
import { SheetIcon } from "./SheetBar";
import { dragWindowFromGap } from "./windowDrag";
import { isUnsaved, tabLabel, type DocTab, type Tab } from "./tabs";

// What hovering a tab says: where a file is, or that a note isn't one yet.
const tabHint = (t: Tab) =>
  t.kind === "untitled" ? "Not saved to a file yet" : t.kind === "board" ? `${t.path}, shown as a board` : t.path;

/** A table open as a sheet (sheets.ts), as the strip shows it: a tab of its
 *  own, right after its note's. */
export type SheetTab = { id: string; tabId: string; label: string };

type Props = {
  tabs: Tab[];
  activeId: string | null;
  // Tables open as sheets, and the one the note in front shows in place of
  // itself: then its tab is the lit one, not the note's. A sheet's tab is
  // switched to and closed like any other; it is not moved along the strip
  // (it stays after its note's), and it can be dragged down out of it.
  sheets?: readonly SheetTab[];
  activeSheetId?: string | null;
  onSwitchSheet?: (id: string) => void;
  onCloseSheet?: (id: string) => void;
  // The active document's pending-autosave state. A file's tab shows the
  // edited dot only for that moment — inactive tabs have already autosaved —
  // while an untitled note's shows it for as long as the note has text: it
  // is unsaved until it is given a file.
  dirty: boolean;
  onSwitch: (id: string) => void;
  onClose: (id: string) => void;
  // Close Others, Close to the Right and Close All, from a tab's right-click
  // menu: close `ids`. `keep` is the tab the menu was raised on (null for
  // Close All), which comes to the front if the active tab is closing.
  onCloseTabs: (ids: string[], keep: string | null) => void;
  /** A new untitled note; absent where the platform keeps none. */
  onNewNote?: () => void;
  onReorder: (tabs: Tab[]) => void;
  // Dragging a tab DOWN out of the bar hands the gesture to the host (the
  // split-view drop zones): `onDragOut` streams pointer positions while the
  // tab is below the bar, `onDragOutEnd` commits the drop, `onDragOutCancel`
  // fires when the pointer comes back up into the bar (or the drag dies).
  // Reordering pauses while the tab is out. A sheet's tab names its note's
  // tab and itself.
  onDragOut?: (tabId: string, x: number, y: number, sheetId?: string) => void;
  onDragOutEnd?: (tabId: string, x: number, y: number, sheetId?: string) => void;
  onDragOutCancel?: () => void;
  // Rendered at the bar's left edge, before the tabs. The bar is the window's
  // title row, and with no left column showing the app puts the traffic-light
  // lead (the panel toggles) here so the tabs start after it.
  leading?: React.ReactNode;
  // Rendered at the bar's right edge, after the tab strip (the app puts the
  // MD/HTML view toggle here).
  trailing?: React.ReactNode;
  // Back (-1) and Forward (1) in the active tab, the arrows before the tabs;
  // `steps` says which way it can go.
  onStep: (by: -1 | 1) => void;
  steps: { back: boolean; forward: boolean };
  // What a file's tab offers in its right-click menu after the Close items,
  // in groups a line apart. An untitled note's offers only those.
  fileItems: (tab: DocTab) => ContextMenuItem[][];
  // The absolute paths with a page of their own on the workspace's domain:
  // those tabs carry the live glyph.
  live: ReadonlySet<string>;
};

const NO_SHEETS: readonly SheetTab[] = [];

// A press only becomes a drag after moving this far, so plain clicks (switch
// tab) are untouched.
const DRAG_THRESHOLD_PX = 4;

export default function TabBar({
  tabs,
  activeId,
  sheets = NO_SHEETS,
  activeSheetId = null,
  onSwitchSheet,
  onCloseSheet,
  dirty,
  onSwitch,
  onClose,
  onCloseTabs,
  onNewNote,
  onReorder,
  onDragOut,
  onDragOutEnd,
  onDragOutCancel,
  leading,
  trailing,
  onStep,
  steps,
  fileItems,
  live,
}: Props) {
  const activeRef = useRef<HTMLDivElement>(null);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [sheetMenu, setSheetMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  // The sheet in front: one of the active note's.
  const activeSheet = sheets.find((sheet) => sheet.id === activeSheetId && sheet.tabId === activeId) ?? null;

  // Keep the active tab in view when switching (e.g. via ⌘N or the sidebar),
  // and when the strip gets narrower.
  const width = useRef(0);
  const showActive = useCallback(() => {
    activeRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, []);
  useEffect(() => showActive(), [activeId, activeSheet?.id, showActive]);

  // Drag-to-reorder. The pressed tab is tracked in a ref (pointermove is
  // high-frequency); reorders are applied live via onReorder, and the new
  // order flows back in through the `tabs` prop. The click that fires after a
  // completed drag must not switch tabs — see suppressClickRef.
  //
  // Dragging DOWN out of the bar flips the gesture into "tear-out" mode
  // (`out`): reordering pauses and the pointer stream goes to the host's
  // split-view drop zones instead; coming back up resumes reordering.
  const dragRef = useRef<{
    id: string;
    // The sheet whose tab is dragged, when it is one.
    sheet: string | null;
    startX: number;
    moved: boolean;
    out: boolean;
    lastX: number;
    lastY: number;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const onTabPointerDown = (e: React.PointerEvent<HTMLButtonElement>, id: string, sheet: string | null = null) => {
    if (e.button !== 0) return; // middle-click stays close, right-click stays menu
    dragRef.current = {
      id,
      sheet,
      startX: e.clientX,
      moved: false,
      out: false,
      lastX: e.clientX,
      lastY: e.clientY,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onTabPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      setDraggingId(drag.sheet ?? drag.id);
    }
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    const strip = stripRef.current;
    if (!strip) return;
    // Below the bar = torn out toward the editor area (the drop zones take
    // over); back inside resumes reordering. Only when a host listens.
    const barRect = (strip.closest(".tab-bar") ?? strip).getBoundingClientRect();
    const isOut = onDragOut != null && e.clientY > barRect.bottom + 6;
    if (isOut !== drag.out) {
      drag.out = isOut;
      if (!isOut) onDragOutCancel?.();
    }
    if (isOut) {
      onDragOut?.(drag.id, e.clientX, e.clientY, drag.sheet ?? undefined);
      return;
    }
    // A sheet's tab stays after its note's.
    if (drag.sheet) return;
    const from = tabs.findIndex((t) => t.id === drag.id);
    if (from < 0) return;
    // Target slot = how many of the OTHER tabs' midpoints lie left of the
    // pointer; that count is exactly the dragged tab's index in the new order.
    let to = 0;
    for (const el of strip.querySelectorAll<HTMLElement>(".tab:not(.is-sheet)")) {
      if (el.dataset.tabId === drag.id) continue;
      const r = el.getBoundingClientRect();
      if (e.clientX > r.left + r.width / 2) to++;
    }
    if (to !== from) {
      const next = [...tabs];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      onReorder(next);
    }
  };

  // A finished drag is followed by a click event on the same button (pointer
  // capture retargets it there) — swallow that one; a cancelled drag has no
  // trailing click, so it must not arm the suppression.
  const endDrag = (cancelled: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.moved) {
      setDraggingId(null);
      if (drag.out) {
        if (cancelled) onDragOutCancel?.();
        else onDragOutEnd?.(drag.id, drag.lastX, drag.lastY, drag.sheet ?? undefined);
      }
      if (!cancelled) {
        suppressClickRef.current = true;
        // The trailing click (if any) fires before the next task; don't let a
        // stale flag swallow a later, real click.
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    }
  };

  // Overflow: when the strip scrolls, offer a trailing "all tabs" menu so an
  // off-screen tab is one click away. Same dismiss pattern as Settings.
  const [overflowing, setOverflowing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const check = () => {
      setOverflowing(el.scrollWidth > el.clientWidth + 1);
      if (el.clientWidth < width.current) showActive();
      width.current = el.clientWidth;
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tabs, showActive]);

  useEffect(() => {
    if (overflowing) return;
    setMenuOpen(false); // the button is gone; don't leave an orphaned popover
  }, [overflowing]);

  useDismiss(() => setMenuOpen(false), menuWrapRef, menuOpen);

  // A tab's right-click menu, with VS Code's tab menu as its model: closing
  // it and its neighbours, then what its file offers. The tab is looked up
  // again each render, so one that closes takes its menu with it.
  const menuTab = tabMenu ? (tabs.find((t) => t.id === tabMenu.id) ?? null) : null;
  const menuGroups = (t: Tab): ContextMenuItem[][] => {
    const at = tabs.indexOf(t);
    const ids = (list: Tab[]) => list.map((o) => o.id);
    return [
      [
        { label: "Close", onClick: () => onClose(t.id) },
        {
          label: "Close other tabs",
          disabled: tabs.length < 2,
          onClick: () => onCloseTabs(ids(tabs.filter((o) => o !== t)), t.id),
        },
        {
          label: "Close tabs to the right",
          disabled: at === tabs.length - 1,
          onClick: () => onCloseTabs(ids(tabs.slice(at + 1)), t.id),
        },
        { label: "Close all tabs", onClick: () => onCloseTabs(ids(tabs), null) },
      ],
      ...(t.kind === "file" ? fileItems(t) : []),
    ];
  };

  return (
    // The bar is the window's title row: its empty stretches move the window.
    <div className={`tab-bar ${leading ? "has-lead" : ""}`} onMouseDown={dragWindowFromGap}>
      {leading}
      <div className="tab-steps">
        <button
          className="tab-step"
          onClick={() => onStep(-1)}
          disabled={!steps.back}
          aria-label="Back"
          title={`Back (${keys("⌘[")})`}
        >
          <ArrowIcon back />
        </button>
        <button
          className="tab-step"
          onClick={() => onStep(1)}
          disabled={!steps.forward}
          aria-label="Forward"
          title={`Forward (${keys("⌘]")})`}
        >
          <ArrowIcon />
        </button>
      </div>
      <div
        className="tab-strip"
        role="tablist"
        ref={stripRef}
        onMouseDown={dragWindowFromGap}
      >
        {tabs.map((t) => {
          // The note in front; its own tab is the lit one unless one of its
          // sheets is what the note shows.
          const current = t.id === activeId;
          const active = current && !activeSheet;
          const edited = isUnsaved(t) || (current && dirty);
          return (
            <Fragment key={t.id}>
            <div
              ref={active ? activeRef : undefined}
              data-tab-id={t.id}
              className={`tab ${active ? "is-active" : ""} ${
                t.id === draggingId ? "is-dragging" : ""
              } ${t.missing ? "is-missing" : ""}`}
              onContextMenu={(e) => {
                e.preventDefault();
                setTabMenu({ x: e.clientX, y: e.clientY, id: t.id });
              }}
            >
              <button
                role="tab"
                aria-selected={active}
                className="tab-main"
                title={tabHint(t)}
                onClick={() => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false;
                    return;
                  }
                  onSwitch(t.id);
                }}
                onPointerDown={(e) => onTabPointerDown(e, t.id)}
                onPointerMove={onTabPointerMove}
                onPointerUp={() => endDrag(false)}
                onPointerCancel={() => endDrag(true)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onClose(t.id); // middle-click closes
                  }
                }}
              >
                <span className="tab-icon">{t.kind === "board" ? <BoardIcon /> : <NoteIcon />}</span>
                <span className="tab-label">{tabLabel(t)}</span>
                {t.kind !== "untitled" && live.has(t.path) && (
                  <span className="tab-live" title="Live on the web" data-testid="tab-live">
                    <LiveGlyph />
                  </span>
                )}
              </button>
              {/* Unsaved changes show as a dot where the × sits (the macOS
                  "edited" convention); hovering the tab brings the × back. */}
              <button
                className={`tab-close ${edited ? "is-dirty" : ""}`}
                aria-label={
                  edited ? `Close ${tabLabel(t)} (unsaved changes)` : `Close ${tabLabel(t)}`
                }
                // In a window that is not the app's, ⌘W is the window's own.
                title={backend.windows ? `Close tab (${keys("⌘W")})` : "Close tab"}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(t.id);
                }}
              >
                <CloseIcon />
                <span className="tab-dirty-dot" aria-hidden />
              </button>
            </div>
            {sheets
              .filter((sheet) => sheet.tabId === t.id)
              .map((sheet) => {
                const lit = sheet.id === activeSheet?.id;
                return (
                  <div
                    key={sheet.id}
                    ref={lit ? activeRef : undefined}
                    data-sheet-id={sheet.id}
                    className={`tab is-sheet ${lit ? "is-active" : ""} ${sheet.id === draggingId ? "is-dragging" : ""}`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSheetMenu({ x: e.clientX, y: e.clientY, id: sheet.id });
                    }}
                  >
                    <button
                      role="tab"
                      aria-selected={lit}
                      className="tab-main"
                      title={`${sheet.label}, a table of ${tabLabel(t)}`}
                      onClick={() => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        onSwitchSheet?.(sheet.id);
                      }}
                      onPointerDown={(e) => onTabPointerDown(e, t.id, sheet.id)}
                      onPointerMove={onTabPointerMove}
                      onPointerUp={() => endDrag(false)}
                      onPointerCancel={() => endDrag(true)}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          onCloseSheet?.(sheet.id); // middle-click closes
                        }
                      }}
                    >
                      <span className="tab-icon">
                        <SheetIcon />
                      </span>
                      <span className="tab-label">{sheet.label}</span>
                    </button>
                    <button
                      className="tab-close"
                      aria-label={`Close ${sheet.label}`}
                      title={backend.windows ? `Close tab (${keys("⌘W")})` : "Close tab"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseSheet?.(sheet.id);
                      }}
                    >
                      <CloseIcon />
                    </button>
                  </div>
                );
              })}
            </Fragment>
          );
        })}
        {onNewNote && (
          <button
            className="tab-new"
            onClick={onNewNote}
            aria-label="New note"
            title={`New note (${keys("⌘N")} / ${keys("⌘T")})`}
          >
            <PlusIcon />
          </button>
        )}
      </div>
      {tabMenu && menuTab && (
        <ContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          groups={menuGroups(menuTab)}
          onClose={() => setTabMenu(null)}
        />
      )}
      {sheetMenu && sheets.some((sheet) => sheet.id === sheetMenu.id) && (
        <ContextMenu
          x={sheetMenu.x}
          y={sheetMenu.y}
          groups={[[{ label: "Close", onClick: () => onCloseSheet?.(sheetMenu.id) }]]}
          onClose={() => setSheetMenu(null)}
        />
      )}
      {overflowing && (
        <div ref={menuWrapRef} className="tab-overflow">
          <button
            className="tab-overflow-btn"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="All tabs"
            aria-expanded={menuOpen}
            title="All tabs"
          >
            <ChevronDownIcon />
          </button>
          {menuOpen && (
            <div className="tab-overflow-menu" role="menu" aria-label="Open tabs">
              {tabs.map((t) => {
                const active = t.id === activeId && !activeSheet;
                return (
                  <Fragment key={t.id}>
                  <button
                    role="menuitemradio"
                    aria-checked={active}
                    className={`tab-overflow-item ${active ? "is-active" : ""} ${
                      t.missing ? "is-missing" : ""
                    }`}
                    title={tabHint(t)}
                    onClick={() => {
                      setMenuOpen(false);
                      onSwitch(t.id);
                    }}
                  >
                    <span className="tab-overflow-check">
                      {active ? <CheckIcon /> : null}
                    </span>
                    <span className="tab-overflow-label">{tabLabel(t)}</span>
                  </button>
                  {sheets
                    .filter((sheet) => sheet.tabId === t.id)
                    .map((sheet) => (
                      <button
                        key={sheet.id}
                        role="menuitemradio"
                        aria-checked={sheet.id === activeSheet?.id}
                        className={`tab-overflow-item is-sheet ${sheet.id === activeSheet?.id ? "is-active" : ""}`}
                        title={`${sheet.label}, a table of ${tabLabel(t)}`}
                        onClick={() => {
                          setMenuOpen(false);
                          onSwitchSheet?.(sheet.id);
                        }}
                      >
                        <span className="tab-overflow-check">{sheet.id === activeSheet?.id ? <CheckIcon /> : null}</span>
                        <span className="tab-overflow-label">{sheet.label}</span>
                      </button>
                    ))}
                  </Fragment>
                );
              })}
            </div>
          )}
        </div>
      )}
      {trailing}
    </div>
  );
}

function CloseIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="9" y1="13" x2="15" y2="13" />
      <line x1="9" y1="17" x2="13" y2="17" />
    </svg>
  );
}

// The broadcast mark a live page carries on its tab.
function LiveGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden
    >
      <circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" />
      <path d="M5.4 5.4a3.7 3.7 0 0 0 0 5.2M10.6 5.4a3.7 3.7 0 0 1 0 5.2M3.3 3.3a6.6 6.6 0 0 0 0 9.4M12.7 3.3a6.6 6.6 0 0 1 0 9.4" />
    </svg>
  );
}

// Back points left, Forward right.
function ArrowIcon({ back = false }: { back?: boolean }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {back ? (
        <>
          <line x1="19" y1="12" x2="5" y2="12" />
          <polyline points="12 19 5 12 12 5" />
        </>
      ) : (
        <>
          <line x1="5" y1="12" x2="19" y2="12" />
          <polyline points="12 5 19 12 12 19" />
        </>
      )}
    </svg>
  );
}

function PlusIcon() {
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
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ChevronDownIcon() {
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
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}
