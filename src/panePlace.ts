// A place in a note's pane, kept by what is there and not by how far the
// pane is scrolled.
//
// A long table draws only the rows near what its pane shows (tableFit.ts),
// and a row never drawn is taken for one line high until it is. So how far
// down something lies is not known for good until the rows above it have
// been drawn: a number of pixels kept from before, or worked out a moment
// ago, can be a different place by the time the pane is there. Three things
// follow, and all are here.
//
// - Whoever scrolls a pane to a place then holds it (`hold`): for the few
//   frames in which the rows around it are drawn, what was scrolled to is
//   put back where it was put whenever the page moves it. Browsers do this
//   themselves for most changes above what is in view (scroll anchoring),
//   but not for all of them and not all alike: not for rows drawn in the
//   frames right after a jump, and what they hold is the top of the view,
//   which is no use to a caret put at its foot.
// - A scroll that travels (`glideTo`) is made here, a frame at a time,
//   towards where its target is in that frame. The browser's own smooth
//   scroll goes to where the target was when it started, and past a long
//   table that is somewhere else by the time it arrives.
// - A place kept for later (`placeIn`, `showPlace`) is the block at the top
//   of the pane, the row if that block is a table, and how far its top is
//   from the pane's: found again and held, it is the same place whatever
//   was drawn the last time.

import type { EditorView } from "@milkdown/kit/prose/view";

/** A place in a pane: the block of the note at its top, as its number among
 *  the note's blocks; the row at its top, if that block is a table; how far
 *  above the pane's top that block or row starts; and how far the pane was
 *  scrolled down and sideways, of which the first stands in where the block
 *  is not found. */
export type PanePlace = { top: number; left: number; block: number; row: number; above: number };
/** The top of a note. */
export const START: PanePlace = { top: 0, left: 0, block: -1, row: -1, above: 0 };

const TABLE = "dk-table";
/** A table shown as a sheet: the one block of its note on the page, its
 *  header row kept under the top of the pane where the table says it is
 *  frozen (tableSheetFrame.ts). */
const SHEET = "dk-sheet";
/** Frames in a row with nothing to put back before a held place is taken
 *  for settled. A scroll is answered by its pane a frame later (rows said
 *  to be near, tablePane.ts), those rows are laid out in the frame after,
 *  and Chromium draws rows of its own choosing a frame after that. */
const SETTLED = 6;
/** How long a place is held at most, and waited for when it is not on the
 *  page yet: a note is laid out over several frames after it is shown. */
const HOLD_MS = 800;
/** A scroll that travels covers all but a third of what is left of its way
 *  in this long (and so nearly all of it in half a second), however far. */
const GLIDE_MS = 90;
const GLIDE_MOST_MS = 1500;

/** What each pane is doing here, and how to end it. */
const holds = new WeakMap<HTMLElement, () => void>();
/** What a reader does to scroll a pane. */
const ENDS = ["wheel", "touchmove", "keydown", "mousedown"] as const;

const NOTE = ".milkdown .ProseMirror";

/** The pane a note, or something in it, is in: the nearest box above the
 *  note that scrolls up and down, and where none does, the page itself
 *  (the iPhone's editor, ios-editor/: its web view scrolls the page).
 *  Looked for from the note up: inside it a wide table has a scroller of
 *  its own, sideways, which the page takes for one that scrolls both ways. */
export function paneOf(el: Element): HTMLElement | null {
  for (let at = (el.closest(NOTE) ?? el).parentElement; at; at = at.parentElement) {
    const flow = getComputedStyle(at).overflowY;
    if (flow === "auto" || flow === "scroll") return at;
  }
  const page = document.scrollingElement;
  return page instanceof HTMLElement && page.contains(el) ? page : null;
}

/** The page itself is the pane: it shows what the window shows, and its
 *  scrolling is the document's to say. */
const isPage = (pane: HTMLElement) => pane === document.scrollingElement;

/** Where a pane says it scrolled. */
export const scrollOf = (pane: HTMLElement): EventTarget => (isPage(pane) ? pane.ownerDocument : pane);

/** The top and the bottom of what a pane shows, in the window. */
export function shownIn(pane: HTMLElement): { top: number; bottom: number } {
  if (isPage(pane)) return { top: 0, bottom: pane.clientHeight };
  const box = pane.getBoundingClientRect();
  return { top: box.top, bottom: box.bottom };
}

/** What a pane shows, in the window: where that starts, and how big it
 *  is without the pane's own scroll bars. */
export function portOf(pane: HTMLElement): { top: number; left: number; width: number; height: number } {
  const box = isPage(pane) ? { top: 0, left: 0 } : pane.getBoundingClientRect();
  return { top: box.top, left: box.left, width: pane.clientWidth, height: pane.clientHeight };
}

/** Says when a pane shows more or less than it did, and once to begin
 *  with, as an observer of its size does. The page's own box is as tall as
 *  what is in it: how much of it the window shows is the window's to say.
 *  Answers how to stop. */
export function watchPort(pane: HTMLElement, changed: () => void): () => void {
  const observer = new ResizeObserver(changed);
  observer.observe(pane);
  const page = isPage(pane) ? pane.ownerDocument.defaultView : null;
  page?.addEventListener("resize", changed);
  return () => {
    observer.disconnect();
    page?.removeEventListener("resize", changed);
  };
}

/** Something a pane does over several frames: ended by the reader's own
 *  scroll, by whoever scrolls the pane next (`release`), or by itself
 *  (the function returned). `ended` undoes what it set up. */
function begin(pane: HTMLElement, ended: () => void): () => void {
  release(pane);
  const stop = () => {
    for (const type of ENDS) pane.removeEventListener(type, stop, true);
    if (holds.get(pane) === stop) holds.delete(pane);
    ended();
  };
  for (const type of ENDS) pane.addEventListener(type, stop, { capture: true, passive: true });
  holds.set(pane, stop);
  return stop;
}

/** Ends what a pane is doing here: it is about to be scrolled somewhere
 *  else. */
export function release(pane: HTMLElement): void {
  holds.get(pane)?.();
}

/** Holds something where it is in its pane, or `above` px above the pane's
 *  top, while the page around it settles. `where` says where it is now (its
 *  top, in the window), null while it is not on the page yet, or false once
 *  there is nothing to hold any more. A pane holds one thing at a time. */
export function hold(pane: HTMLElement, where: () => number | null | false, above?: number): void {
  const until = performance.now() + HOLD_MS;
  let frame = 0;
  let quiet = 0;
  let want = above === undefined ? null : -above;
  let watched: Element | null = null;
  const stop = begin(pane, () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
  });
  /** Puts it back if it moved. False once there is nothing to hold. */
  const put = (): boolean => {
    const at = pane.isConnected ? where() : false;
    if (at === false) return false;
    if (at === null) return true;
    const off = at - shownIn(pane).top;
    want ??= off;
    if (Math.abs(off - want) <= 0.5) quiet++;
    else {
      // A pane not tall enough yet goes as far as it can, and is asked
      // again.
      pane.scrollTop += off - want;
      quiet = 0;
    }
    return true;
  };
  // The note changed height: put back there and then, before the change
  // is painted. A frame's own look would be one painted frame late.
  const sizes = new ResizeObserver(() => {
    if (!put()) stop();
  });
  const look = () => {
    frame = 0;
    const note = noteOf(pane);
    if (note !== watched) {
      if (watched) sizes.unobserve(watched);
      if ((watched = note)) sizes.observe(note);
    }
    if (!put() || quiet >= SETTLED || performance.now() >= until) stop();
    else frame = requestAnimationFrame(look);
  };
  look();
}

/** The editor's selection held where it is in its pane: it was just
 *  scrolled to, by where it was then. */
export function holdSelection(view: EditorView, pane: HTMLElement): void {
  const selection = view.state.selection;
  hold(pane, () => {
    if (view.isDestroyed || view.state.selection !== selection) return false;
    try {
      return view.coordsAtPos(selection.head).top;
    } catch {
      return false;
    }
  });
}

/** The box of an element, or of the nearest thing around it that has one:
 *  what a row not drawn holds has none until the row is. */
function boxOf(el: Element): DOMRect | null {
  for (let at: Element | null = el; at; at = at.parentElement) if (at.getClientRects().length > 0) return at.getBoundingClientRect();
  return null;
}

/** Brings an element of a note to the top of its pane (`gap` px under it)
 *  or to the middle, travelling there, and holds it. Sideways, a table it
 *  is in is scrolled just far enough to show it. Whoever asks for less
 *  motion gets none: the element is there at once. */
export function glideTo(el: Element, to: "start" | "center", gap = 0): void {
  const pane = paneOf(el);
  if (!pane) return;
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (let at = el.parentElement; at && at !== pane; at = at.parentElement) {
    if (at.scrollWidth <= at.clientWidth + 1) continue;
    const flow = getComputedStyle(at).overflowX;
    if (flow !== "auto" && flow !== "scroll") continue;
    const box = at.getBoundingClientRect();
    const it = boxOf(el);
    if (!it) break;
    const right = box.left + at.clientWidth;
    const by = it.left < box.left ? it.left - box.left : it.right > right ? Math.min(it.right - right, it.left - box.left) : 0;
    if (by) at.scrollBy({ left: by, behavior: calm ? "auto" : "smooth" });
  }
  /** How far under the pane's top the element belongs, and where it is. */
  const below = (box: DOMRect) => (to === "start" ? gap : Math.max(0, (pane.clientHeight - box.height) / 2));
  const held = () => {
    const box = el.isConnected ? boxOf(el) : null;
    if (!box) return;
    hold(pane, () => (el.isConnected ? (boxOf(el)?.top ?? false) : false), -below(box));
  };
  let frame = 0;
  let last = performance.now();
  const until = last + GLIDE_MOST_MS;
  const stop = begin(pane, () => cancelAnimationFrame(frame));
  const step = (now: number) => {
    frame = 0;
    const box = el.isConnected && pane.isConnected ? boxOf(el) : null;
    if (!box) return stop();
    // What is left of the way, by where the element is now.
    const left = box.top - shownIn(pane).top - below(box);
    const from = pane.scrollTop;
    const part = calm || now >= until ? 1 : 1 - Math.exp(-Math.max(1, now - last) / GLIDE_MS);
    last = now;
    // At least a pixel a frame: the last of the way is not crept along.
    const by = Math.abs(left) <= 1 ? left : Math.sign(left) * Math.max(1, Math.abs(left) * part);
    pane.scrollTop = from + by;
    // There, or as near as the pane goes (its end).
    if (Math.abs(left - by) <= 0.5 || Math.abs(pane.scrollTop - from) < 0.5) {
      stop();
      held();
    } else frame = requestAnimationFrame(step);
  };
  step(last);
}

/** The first of `els`, from `from` on, that ends below `y`. */
function firstBelow(els: HTMLCollection, y: number, from = 0): number {
  let low = from;
  let high = els.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (els[mid].getBoundingClientRect().bottom > y) high = mid;
    else low = mid + 1;
  }
  return low;
}

const noteOf = (pane: HTMLElement) => pane.querySelector<HTMLElement>(NOTE);
const rowsOf = (block: Element) => (block.classList.contains(TABLE) ? (block.querySelector("tbody")?.children ?? null) : null);

/** The place a pane is at. */
export function placeIn(pane: HTMLElement): PanePlace {
  const top = pane.scrollTop;
  const left = pane.scrollLeft;
  const none = { top, left, block: -1, row: -1, above: 0 };
  const note = noteOf(pane);
  if (!note || note.children.length === 0 || top <= 0) return none;
  const edge = shownIn(pane).top;
  const sheet = note.querySelector(`:scope > .${SHEET}`);
  if (sheet) {
    // A sheet's rows go under its header row where that is frozen, and
    // past the top of the pane where it is not.
    const rows = rowsOf(sheet);
    if (!rows || rows.length < 2) return none;
    const row = firstBelow(rows, Math.max(edge, rows[0].getBoundingClientRect().bottom), 1);
    return { top, left, block: [...note.children].indexOf(sheet), row, above: edge - rows[row].getBoundingClientRect().top };
  }
  let block = firstBelow(note.children, edge);
  // What has no box (a block the page does not show) is no place.
  while (block < note.children.length && note.children[block].getClientRects().length === 0) block++;
  if (block >= note.children.length) return none;
  const rows = rowsOf(note.children[block]);
  const row = rows && rows.length > 0 ? firstBelow(rows, edge) : -1;
  const el = row >= 0 && rows ? rows[row] : note.children[block];
  return { top, left, block, row, above: edge - el.getBoundingClientRect().top };
}

/** A pane put at a place it was at, and held there while its note settles.
 *  A note that no longer has the block is scrolled as far as it was. */
export function showPlace(pane: HTMLElement, place: PanePlace): void {
  /** As far as it was, once the pane is big enough to be there. */
  const far = () => {
    const until = performance.now() + HOLD_MS;
    let frame = 0;
    const stop = begin(pane, () => cancelAnimationFrame(frame));
    const put = () => {
      frame = 0;
      pane.scrollTo(place.left, place.top);
      if (pane.isConnected && (pane.scrollTop < place.top - 1 || pane.scrollLeft < place.left - 1) && performance.now() < until)
        frame = requestAnimationFrame(put);
      else stop();
    };
    put();
  };
  if (place.block < 0) return far();
  pane.scrollLeft = place.left;
  hold(
    pane,
    () => {
      const note = noteOf(pane);
      if (!note || note.children.length === 0) return null;
      const block = note.children[place.block];
      const rows = block && place.row >= 0 ? rowsOf(block) : null;
      const el = rows ? rows[place.row] : block;
      if (el && el.getClientRects().length > 0) {
        if (pane.scrollLeft < place.left - 1) pane.scrollLeft = place.left;
        return el.getBoundingClientRect().top;
      }
      // The note is another than it was.
      far();
      return false;
    },
    place.above,
  );
}
