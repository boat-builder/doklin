// A place in a note's pane, kept by what is there and not by how far the
// pane is scrolled.
//
// A long table draws only the rows near what its pane shows (tableFit.ts),
// and a row never drawn is taken for one line high until it is. So how far
// down something lies is not known for good until the rows above it have
// been drawn: a number of pixels kept from before, or worked out a moment
// ago, can be a different place by the time the pane is there. Two things
// follow, and both are here.
//
// - Whoever scrolls a pane to a place then holds it (`hold`): for the few
//   frames in which the rows around it are drawn, what was scrolled to is
//   put back where it was put whenever the page moves it. Browsers do this
//   themselves for most changes above what is in view (scroll anchoring),
//   but not for all of them and not all alike: not for rows drawn in the
//   frames right after a jump, and what they hold is the top of the view,
//   which is no use to a caret put at its foot.
// - A place kept for later (`placeOf`, `showPlace`) is the block at the top
//   of the pane, the row if that block is a table, and how far its top is
//   from the pane's: found again and held, it is the same place whatever
//   was drawn the last time.

/** A place in a pane: the block of the note at its top, as its number among
 *  the note's blocks; the row at its top, if that block is a table; how far
 *  above the pane's top that block or row starts; and how far the pane was
 *  scrolled, which stands in where the block is not found. */
export type Place = { top: number; block: number; row: number; above: number };

const TABLE = "dk-table";
/** Frames in a row with nothing to put back before a held place is taken
 *  for settled. A scroll is answered by its pane a frame later (rows said
 *  to be near, tablePane.ts), those rows are laid out in the frame after,
 *  and Chromium draws rows of its own choosing a frame after that. */
const SETTLED = 6;
/** How long a place is held at most, and waited for when it is not on the
 *  page yet: a note is laid out over several frames after it is shown. */
const HOLD_MS = 800;

const holds = new WeakMap<HTMLElement, () => void>();
/** What a reader does to scroll a pane. */
const ENDS = ["wheel", "touchmove", "keydown", "mousedown"] as const;

/** Holds something where it is in its pane, or `above` px above the pane's
 *  top, while the page around it settles. `where` says where it is now (its
 *  top, in the window), null while it is not on the page yet, or false once
 *  there is nothing to hold any more. The reader's own scroll ends it at
 *  once; whoever else scrolls the pane ends it first (`release`). A pane
 *  holds one thing at a time. */
export function hold(pane: HTMLElement, where: () => number | null | false, above?: number): void {
  release(pane);
  const until = performance.now() + HOLD_MS;
  let frame = 0;
  let quiet = 0;
  let want = above === undefined ? null : -above;
  let watched: Element | null = null;
  const stop = () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    for (const type of ENDS) pane.removeEventListener(type, stop, true);
    if (holds.get(pane) === stop) holds.delete(pane);
  };
  /** Puts it back if it moved. False once there is nothing to hold. */
  const put = (): boolean => {
    const at = pane.isConnected ? where() : false;
    if (at === false) return false;
    if (at === null) return true;
    const off = at - pane.getBoundingClientRect().top;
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
  for (const type of ENDS) pane.addEventListener(type, stop, { capture: true, passive: true });
  holds.set(pane, stop);
  look();
}

/** Ends what a pane holds: it is about to be scrolled somewhere else. */
export function release(pane: HTMLElement): void {
  holds.get(pane)?.();
}

/** The first of `els` that ends below `y`. */
function firstBelow(els: HTMLCollection, y: number): number {
  let low = 0;
  let high = els.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (els[mid].getBoundingClientRect().bottom > y) high = mid;
    else low = mid + 1;
  }
  return low;
}

const noteOf = (pane: HTMLElement) => pane.querySelector<HTMLElement>(".milkdown .ProseMirror");
const rowsOf = (block: Element) => (block.classList.contains(TABLE) ? (block.querySelector("tbody")?.children ?? null) : null);

/** The place a pane is at. */
export function placeOf(pane: HTMLElement): Place {
  const top = pane.scrollTop;
  const note = noteOf(pane);
  if (!note || note.children.length === 0 || top <= 0) return { top, block: -1, row: -1, above: 0 };
  const edge = pane.getBoundingClientRect().top;
  const block = firstBelow(note.children, edge);
  const rows = rowsOf(note.children[block]);
  const row = rows && rows.length > 0 ? firstBelow(rows, edge) : -1;
  const el = row >= 0 && rows ? rows[row] : note.children[block];
  return { top, block, row, above: edge - el.getBoundingClientRect().top };
}

/** A pane put at a place it was at, and held there while its note settles.
 *  A note that no longer has the block is scrolled as far as it was. */
export function showPlace(pane: HTMLElement, place: Place): void {
  if (place.block < 0) {
    release(pane);
    // As far as it was, once the pane is tall enough to be there.
    const until = performance.now() + HOLD_MS;
    const put = () => {
      pane.scrollTop = place.top;
      if (pane.isConnected && pane.scrollTop < place.top - 1 && performance.now() < until) requestAnimationFrame(put);
    };
    put();
    return;
  }
  hold(
    pane,
    () => {
      const block = noteOf(pane)?.children[place.block];
      if (!block) return null;
      const rows = place.row >= 0 ? rowsOf(block) : null;
      const el = rows?.[place.row] ?? block;
      return el.getBoundingClientRect().top;
    },
    place.above,
  );
}
