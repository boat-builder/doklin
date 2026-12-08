// A table drawn a row at a time (tableFit.ts), in its pane: what the pane's
// size and scroll mean for it. Which rows are drawn, the room a wide table
// has, the edge more of it lies past, and its header row kept in view.
//
// Rows. A row out of view is left to the browser to skip, and taken to be
// as tall as it was when last drawn, or one line. Left to itself the
// browser draws a row when it comes into view, and in WebKit that is too
// late twice over. The row is blank for a frame as it comes in. And when it
// turns out taller than it was taken to be, everything under it moves down:
// a browser keeps what is on screen in place when something above it
// changes size (scroll anchoring), but WebKit does not when the change is a
// row it has just decided to draw. Scrolling up through a long table, the
// page ran away under the wheel, up to half as far again as it was
// scrolled. (Putting the scroll right from script is no way out: a scroll
// set while WebKit is animating one stops the animation.) So a table says
// itself which of its rows are near what its pane shows: those within a
// pane's height above and below. They are drawn whether in view or not
// (`ROW_KEPT`, set by tableFit's plugin), so a row is drawn before it comes
// in, and it grows, if it grows, out of view, as a change like any other,
// which every browser keeps the place over. The rows are asked for again
// whenever the pane is scrolled, in the same frame, and whenever a table or
// its pane changes size. No one frame draws more new rows than the pane
// shows (`fill`): after a jump, or under a scroll faster than a pane a
// frame, that is the rows in view, and the ones around them come in the
// frames after, the side the pane is moving to first. Drawing all three
// panes' worth at once made every frame of a fast scroll three times as
// long. A table shown as a sheet (tableSheetFrame.ts) is in its pane for
// this alone (`bare`): its room and its header row are the sheet's.
//
// Room. A table wider than the text's column grows evenly into the margins
// on both sides, as far as `GUTTER` from the edges of the room the note has
// (the editor's own element inside its padding: a rail of comment cards is
// outside that), or as far as its editor's styles say (the Mac's and the
// browser's keep clear the lane on the left where the block handle stands
// beside the table), and scrolls sideways from there. Only a table that is a
// block of the note itself: one in a list, a quote or a callout keeps to
// what it is in. How far a table can grow is measured here and written on
// its room when the pane or the table changes size. Css cannot be asked:
// its one way to know a pane's width from inside the text (container units)
// makes the editor a container, and WebKit styles every element of a
// container again whenever the container changes size (a resize of a
// 12,000-cell note took 267 ms that way, 57 ms this way).
//
// Over the table. Where a table scrolls sideways a shadow lies on the edge
// more of it is past, and while its rows go by the top of the pane a copy
// of its header row stays there. Both lie over the table (`TABLE_OVER`),
// never in it. The copy cannot be the row itself: the row is in the table's
// sideways scroller, and what is in a scroller sticks to that scroller,
// which never scrolls up or down. The copy sticks by the page's own layout,
// so it moves with the scroll and not a frame behind it; script only shows
// it, as soon as the table's top is past the pane's, and moves it sideways
// with the table. It is not shown while the selection is in the header row:
// a row partly in view would have its caret under the copy.

import { paneOf, scrollOf, shownIn } from "./panePlace";
import { COLOUR_ATTR } from "./tableColour";

/** Rows of a table, first to last. */
type Rows = { first: number; last: number };

/** The rows of a table near what its pane shows, or none. */
export type Near = Rows | null;

/** What lies over a table, and there the copy of its header row: the box
 *  that sticks to the top of the pane and shows as much of the copy as the
 *  table's room is wide, and the copied row in it, which moves sideways
 *  with the table. */
export const TABLE_OVER = "dk-table-over";
export const TABLE_HEAD = "dk-table-head";
export const TABLE_HEAD_ROW = "dk-table-head-row";
/** A copy of a cell, set as a cell is (App.css). */
export const TABLE_CELL_COPY = "dk-table-cell";
/** A copy of a cell of the header row, set as one of those is wherever the
 *  copy stands: in the row kept at the top of the pane, or among the copies
 *  measured (tableFit.ts). */
export const TABLE_HEAD_COPY = "dk-table-cell-head";

/** The least a grown table keeps clear of each edge of the note's room,
 *  where its editor's styles say no other (`--dk-table-clear-left` and
 *  `-right` on the table's block): the add-column bar fits in it
 *  (tableGrips.ts). */
const GUTTER = 24;

/** What an element says of its own colour, said by its copy too. */
function sameColour(from: Element | null | undefined, to: Element): void {
  const colour = from?.getAttribute(COLOUR_ATTR);
  if (colour) to.setAttribute(COLOUR_ATTR, colour);
  else to.removeAttribute(COLOUR_ATTR);
}

/** A copy of a cell with all it holds and its own colour, for the page to
 *  lay out or show somewhere the cell itself is not. */
export function cellCopy(cell: Element): HTMLElement {
  const copy = document.createElement("div");
  copy.className = cell.nodeName === "TH" ? `${TABLE_CELL_COPY} ${TABLE_HEAD_COPY}` : TABLE_CELL_COPY;
  sameColour(cell, copy);
  for (const child of cell.childNodes) copy.append(child.cloneNode(true));
  return copy;
}

/** A table's own pieces on the page (tableCells.ts). */
export type TableParts = {
  /** The block the table is, in the text's column. */
  block: HTMLElement;
  room: HTMLElement;
  scroller: HTMLElement;
  /** Its rows. */
  body: HTMLElement;
};

/** What a table is told. */
export type TableTold = {
  /** The rows near what the pane shows are these now. */
  near(near: Near): void;
  /** The pane shows this many rows at most (each a line high): how far
   *  from a row another can be and still be in view with it. */
  reach(rows: number): void;
  /** A cell of the header's copy was pressed: its column. */
  head(column: number): void;
};

/** Where a table can grow: how far to each side, from a block this wide. */
type Free = { left: number; right: number; width: number };

const px = (value: string) => parseFloat(value) || 0;

/** The first of `rows` that ends under `y`, and the last that starts above
 *  it: where a line across the pane falls among them. */
function rowAt(rows: HTMLCollection, y: number): number {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].getBoundingClientRect().bottom > y) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** The rows to keep drawn now, of the ones `want`ed around the ones in
 *  `view`: what is drawn of them already (`now`), and at `most` so many
 *  more, the ones in view before any other (all of them, always), then
 *  the ones the pane is moving to (`down`, or up), then the ones behind.
 *  Drawn rows the pane has left behind altogether are not kept: none of
 *  them is wanted, or they are no longer next to the ones that are. */
function fill(now: Near, view: Rows, want: Rows, down: boolean, most: number): Rows {
  let { first, last } = view;
  let fresh = last - first + 1;
  if (now && now.first <= last + 1 && now.last >= first - 1) {
    fresh -= Math.max(0, Math.min(last, now.last) - Math.max(first, now.first) + 1);
    first = Math.min(first, Math.max(now.first, want.first));
    last = Math.max(last, Math.min(now.last, want.last));
  }
  let more = Math.max(0, most - fresh);
  const ahead = () => {
    const rows = Math.min(more, want.last - last);
    if (rows > 0) ((last += rows), (more -= rows));
  };
  const behind = () => {
    const rows = Math.min(more, first - want.first);
    if (rows > 0) ((first -= rows), (more -= rows));
  };
  if (down) (ahead(), behind());
  else (behind(), ahead());
  return { first, last };
}

class Pane {
  private tables = new Set<TablePlace>();
  private sizes = new ResizeObserver(() => this.later(true));
  /** The rooms watched, and how many tables each is the room of. */
  private rooms = new Map<Element, number>();
  private scrolled = () => this.later(false);
  private frame = 0;
  /** A size changed since the pane last looked, not only where it is
   *  scrolled to. */
  private resized = false;
  /** How far the pane was scrolled when it last looked, and whether it
   *  had moved down since the time before. */
  private top = 0;
  private down = true;
  /** The most rows the pane can show at once (`sized`). */
  private rows = 0;

  constructor(private el: HTMLElement) {
    scrollOf(el).addEventListener("scroll", this.scrolled, { passive: true });
    this.sizes.observe(el);
  }

  get empty(): boolean {
    return this.tables.size === 0;
  }

  add(table: TablePlace, room: Element | null): void {
    this.tables.add(table);
    this.sizes.observe(table.parts.body);
    this.sizes.observe(table.parts.block);
    if (room) {
      const count = this.rooms.get(room) ?? 0;
      if (count === 0) this.sizes.observe(room);
      this.rooms.set(room, count + 1);
    }
  }

  remove(table: TablePlace, room: Element | null): void {
    this.tables.delete(table);
    this.sizes.unobserve(table.parts.body);
    this.sizes.unobserve(table.parts.block);
    if (room) {
      const count = (this.rooms.get(room) ?? 1) - 1;
      if (count > 0) this.rooms.set(room, count);
      else {
        this.rooms.delete(room);
        this.sizes.unobserve(room);
      }
    }
  }

  close(): void {
    cancelAnimationFrame(this.frame);
    this.sizes.disconnect();
    scrollOf(this.el).removeEventListener("scroll", this.scrolled);
  }

  /** A size changed, or the pane scrolled: looked at in the frame that
   *  draws it, never from inside the event. A change to the page made
   *  inside a size's observer is late for everything else that watches a
   *  size. And WebKit keeps what is in view in its place when rows above
   *  it are drawn (it moves the scroll by what they grew) only for a
   *  layout made outside a scroll event: the correction of one made
   *  inside it is dropped, and the note jumps by the rows' height. The
   *  frame's callbacks run after its scroll events and before it is laid
   *  out, so nothing is a frame late. */
  private later(sized: boolean): void {
    this.resized ||= sized;
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.resized) this.sized();
      else this.shown();
    });
  }

  /** Every table's room, then what the pane shows of each. All of them
   *  are read before any is written: the page is laid out once for the
   *  lot. */
  sized(): void {
    this.resized = false;
    // A table moved off with its editor is another pane's now, or none's.
    for (const table of [...this.tables]) table.place(false);
    const rooms = new Map<Element, { left: number; right: number }>();
    const read = [...this.tables].map((table) => [table, table.measure(rooms), table.taken()] as const);
    const reach = this.el.clientHeight;
    // The most rows the pane can show at once: every one as low as a row
    // can be.
    let line = Infinity;
    for (const [, , taken] of read) if (taken > 0 && taken < line) line = taken;
    const rows = (this.rows = reach > 0 && line < Infinity ? Math.ceil(reach / line) : 0);
    for (const [table, free] of read) {
      table.fill(free);
      table.reach(rows);
    }
    this.shown();
  }

  /** Something the pane goes by changed that it does not watch itself. */
  look(): void {
    this.later(true);
  }

  /** What the pane shows of each table now: the rows near it, and whether
   *  its header row is past the top. Nothing is said of rows while the
   *  ones a table has drawn still reach half a pane past both edges: a
   *  table is not told again for every line scrolled. A table told fewer
   *  rows than are near it (`fill`) is looked at again in the next frame,
   *  for more of them. */
  shown(): void {
    const box = shownIn(this.el);
    const reach = this.el.clientHeight;
    if (!(reach > 0)) return;
    const top = this.el.scrollTop;
    if (top !== this.top) this.down = top > this.top;
    this.top = top;
    let short = false;
    for (const table of this.tables) {
      const rows = table.parts.body.children;
      const all = table.parts.body.getBoundingClientRect();
      table.stick(rows.length > 1 && all.top < box.top - 0.5 && all.bottom > box.top + 1);
      let near: Near = null;
      if (rows.length > 0 && all.height > 0 && all.bottom > box.top - reach && all.top < box.bottom + reach) {
        const now = table.near && table.near.last < rows.length ? table.near : null;
        if (now) {
          const first = rowAt(rows, box.top - reach / 2);
          const last = rowAt(rows, box.bottom + reach / 2);
          if (first >= now.first && last <= now.last) continue;
        }
        const want = { first: rowAt(rows, box.top - reach), last: rowAt(rows, box.bottom + reach) };
        const view = { first: rowAt(rows, box.top), last: rowAt(rows, box.bottom) };
        near = fill(now, view, want, this.down, this.rows);
        // Only a table told more rows than it had is looked at again:
        // one that cannot be told more would be looked at for ever.
        if (near.first === table.near?.first && near.last === table.near?.last) continue;
        short ||= near.first !== want.first || near.last !== want.last;
      }
      if (near?.first === table.near?.first && near?.last === table.near?.last) continue;
      table.near = near;
      table.told.near(near);
    }
    if (short) this.later(false);
  }
}

const panes = new WeakMap<HTMLElement, Pane>();

/** One table's place in its pane. */
export class TablePlace {
  private at: HTMLElement | null = null;
  private room: HTMLElement | null = null;
  /** The rows last said to be near. */
  near: Near = null;
  /** How wide the table is, all of it, and how much of that its room
   *  shows. */
  private wide = 0;
  private seen = 0;
  private free: Free | null = null;
  private spread = "";
  private over: HTMLElement | null = null;
  /** The copied header row. */
  private head: HTMLElement | null = null;
  /** The copy is not the header row as it is now. */
  private stale = true;
  private stuck = false;
  private held = false;
  /** Drawn another way that leaves the pane only its rows (`bare`). */
  private plain = false;
  /** The reach last told. */
  private reached = 0;
  /** How far the table is scrolled sideways, as its scroller last said:
   *  asking the scroller has the page laid out there and then. */
  private across = 0;
  private along = () => {
    this.across = this.parts.scroller.scrollLeft;
    this.edges();
  };

  /** A table's pieces, the editor's element (a table that is a block of
   *  the note is its child, and the note's room is the box around it), and
   *  what the table is told. */
  constructor(
    readonly parts: TableParts,
    private editor: HTMLElement,
    readonly told: TableTold,
  ) {
    parts.scroller.addEventListener("scroll", this.along, { passive: true });
  }

  /** The pane the table is in now: an editor is made off its page, and can
   *  be moved from one pane to another with its tables. */
  private join(): Pane | null {
    if (this.at?.contains(this.parts.block)) return panes.get(this.at) ?? null;
    this.leave();
    const el = this.parts.block.isConnected ? paneOf(this.parts.block) : null;
    if (!el) return null;
    let pane = panes.get(el);
    if (!pane) panes.set(el, (pane = new Pane(el)));
    this.room = this.editor.parentElement;
    pane.add(this, this.room);
    this.at = el;
    return pane;
  }

  /** The table is no pane's any more (it is gone, or off the page): none
   *  of its rows are near, it has the room its block has, and nothing lies
   *  over it. */
  private leave(): void {
    if (!this.at) return;
    const pane = panes.get(this.at);
    pane?.remove(this, this.room);
    if (pane?.empty) {
      pane.close();
      panes.delete(this.at);
    }
    this.at = this.room = null;
    this.reached = 0;
    this.fill(null);
    this.stick(false);
    if (!this.near) return;
    this.near = null;
    this.told.near(null);
  }

  /** The table is gone for good. */
  close(): void {
    this.leave();
    this.parts.scroller.removeEventListener("scroll", this.along);
    this.over?.remove();
  }

  /** The table's pane, found if the table had none or is in another now.
   *  The pane looks again now, before anything is painted, when the table
   *  is new to it or `changed`: its rows, or how they are laid out. */
  place(changed: boolean): void {
    const was = this.at;
    const pane = this.join();
    if (pane && (changed || this.at !== was)) pane.sized();
  }

  /** The table is drawn another way that leaves the pane only its rows to
   *  look after (a sheet: its room is the pane, and its header row is its
   *  own to keep in view), or as the note draws it again. Bare, it has the room its
   *  block has and nothing lies over it. */
  bare(bare: boolean): void {
    if (bare === this.plain) return;
    this.plain = bare;
    if (!bare) return;
    this.fill(null);
    this.stick(false);
    // Its rows are another height now, and elsewhere: looked at in the
    // frame that first draws them so.
    if (this.at) panes.get(this.at)?.look();
  }

  /** How high a row never drawn is taken to be: a row of one line, as the
   *  page's styles say it (App.css). */
  taken(): number {
    const row = this.parts.body.lastElementChild;
    if (!row) return 0;
    const said = /([\d.]+)px$/.exec(getComputedStyle(row).containIntrinsicBlockSize);
    return said ? parseFloat(said[1]) : 0;
  }

  /** The pane holds this many rows at most. */
  reach(rows: number): void {
    if (rows === this.reached) return;
    this.reached = rows;
    this.told.reach(rows);
  }

  /** The table is this wide now, all of it. */
  width(wide: number): void {
    if (wide === this.wide) return;
    this.wide = wide;
    this.grow();
  }

  /** The header row is another, or holds something else. */
  header(): void {
    this.stale = true;
    if (this.stuck) this.copy();
  }

  /** The selection is in the header row, or no longer. */
  hold(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    if (held) this.stick(false);
    else if (this.at) panes.get(this.at)?.shown();
  }

  /** Where the table can grow, read from the page: how far its block is
   *  from each edge of the note's room, less the gutter. `rooms` holds
   *  the rooms already read in this pass. */
  measure(rooms: Map<Element, { left: number; right: number }>): Free | null {
    const block = this.parts.block;
    if (this.plain || !block.isConnected) return null;
    const at = block.getBoundingClientRect();
    const room = this.room;
    if (!room || block.parentElement !== this.editor) return { left: 0, right: 0, width: at.width };
    let edges = rooms.get(room);
    if (!edges) {
      const box = room.getBoundingClientRect();
      const set = getComputedStyle(room);
      edges = {
        left: box.left + px(set.borderLeftWidth) + px(set.paddingLeft),
        right: box.right - px(set.borderRightWidth) - px(set.paddingRight),
      };
      rooms.set(room, edges);
    }
    const said = getComputedStyle(block);
    const clear = (side: string) => {
      const value = parseFloat(said.getPropertyValue(`--dk-table-clear-${side}`));
      return Number.isFinite(value) ? value : GUTTER;
    };
    return {
      left: Math.max(0, at.left - edges.left - clear("left")),
      right: Math.max(0, edges.right - at.right - clear("right")),
      width: at.width,
    };
  }

  /** The room there is, as just read. */
  fill(free: Free | null): void {
    this.free = free;
    this.grow();
  }

  /** The table's room for how wide it is: what it is wider than its block
   *  by, half to each side, and what one side has no room for to the
   *  other. */
  private grow(): void {
    const free = this.free;
    const more = free ? Math.max(0, this.wide - free.width) : 0;
    let left = free ? Math.min(free.left, more / 2) : 0;
    const right = free ? Math.min(free.right, more - left) : 0;
    if (free) left = Math.min(free.left, more - right);
    // Whole pixels: a table's rules are one pixel wide.
    left = Math.round(left);
    const end = Math.round(left + right) - left;
    this.seen = free ? free.width + left + end : 0;
    const spread = left || end ? `${left} ${end}` : "";
    if (spread !== this.spread) {
      this.spread = spread;
      this.parts.room.style.marginLeft = left ? `${-left}px` : "";
      this.parts.room.style.marginRight = end ? `${-end}px` : "";
    }
    this.edges();
  }

  /** What lies over the table: made when it is first needed. */
  private lay(): HTMLElement {
    if (!this.over) {
      this.over = document.createElement("div");
      this.over.className = TABLE_OVER;
      this.over.contentEditable = "false";
      this.over.setAttribute("aria-hidden", "true");
      this.parts.room.append(this.over);
    }
    return this.over;
  }

  /** The edges more of the table lies past, and the header's copy moved
   *  along with the table. */
  private edges(): void {
    const at = this.seen > 0 ? this.across : 0;
    const before = at > 0.5;
    const after = this.seen > 0 && this.wide - at > this.seen + 0.5;
    if (before || after || this.over) {
      const over = this.lay();
      over.classList.toggle("more-before", before);
      over.classList.toggle("more-after", after);
    }
    if (this.head) this.head.style.transform = at ? `translateX(${-at}px)` : "";
  }

  /** The header row is past the top of the pane with rows still in view
   *  (or is not): its copy shows, but for a selection in the row itself. */
  stick(stuck: boolean): void {
    stuck = stuck && !this.held && !this.plain;
    if (stuck === this.stuck) return;
    this.stuck = stuck;
    if (stuck && (this.stale || !this.head)) this.copy();
    this.over?.classList.toggle("is-stuck", stuck);
  }

  /** The header's copy as the header row is now. */
  private copy(): void {
    if (!this.head) {
      const box = document.createElement("div");
      box.className = TABLE_HEAD;
      this.head = box.appendChild(document.createElement("div"));
      this.head.className = TABLE_HEAD_ROW;
      // A press on the copy goes to the header row; nothing in the copy is
      // followed or selected.
      box.addEventListener("mousedown", (event) => {
        event.preventDefault();
        const cell = event.target instanceof Element ? event.target.closest(`.${TABLE_HEAD_ROW} > *`) : null;
        if (cell && this.head) this.told.head([...this.head.children].indexOf(cell));
      });
      box.addEventListener("click", (event) => event.preventDefault());
      this.lay().append(box);
      this.edges();
    }
    const row = this.parts.body.firstElementChild;
    const cells = [...(row?.children ?? [])].map((cell) => {
      const copy = cellCopy(cell);
      copy.style.textAlign = (cell as HTMLElement).style.textAlign;
      return copy;
    });
    // Coloured as the row is; its columns' colours find the copy by its
    // place in the row, as they find a cell (tableTints.ts).
    sameColour(row, this.head);
    this.head.replaceChildren(...cells);
    this.stale = false;
  }
}
