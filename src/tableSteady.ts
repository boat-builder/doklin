// A pane's tables drawn a row at a time (tableFit.ts): which rows are drawn.
//
// A row out of view is left to the browser to skip, and taken to be as tall
// as it was when last drawn, or one line. Left to itself the browser draws
// a row when it comes into view, and in WebKit that is too late twice over.
// The row is blank for a frame as it comes in. And when it turns out taller
// than it was taken to be, everything under it moves down: a browser keeps
// what is on screen in place when something above it changes size (scroll
// anchoring), but WebKit does not when the change is a row it has just
// decided to draw. Scrolling up through a long table, the page ran away
// under the wheel, up to half as far again as it was scrolled. (Putting
// the scroll right from script is no way out: a scroll set while WebKit is
// animating one stops the animation.)
//
// So a table says itself which of its rows are near what its pane shows:
// those within a pane's height above and below. They are drawn whether in
// view or not (`ROW_KEPT`, set by tableFit's plugin), so a row is drawn
// before it comes in, and it grows, if it grows, out of view, as a change
// like any other, which every browser keeps the place over. The rows are
// asked for again whenever the pane is scrolled, in the same frame, and
// whenever a table or its pane changes size.

/** The rows of a table near what its pane shows, first to last, or none. */
export type Near = { first: number; last: number } | null;

/** The nearest box above an element that scrolls up and down. */
function scrollerOf(el: Element): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const flow = getComputedStyle(at).overflowY;
    if (flow === "auto" || flow === "scroll") return at;
  }
  return null;
}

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

class Pane {
  private tables = new Set<TableSteady>();
  private sizes = new ResizeObserver(() => this.later());
  private scrolled = () => this.place();
  private frame = 0;

  constructor(private el: HTMLElement) {
    el.addEventListener("scroll", this.scrolled, { passive: true });
    this.sizes.observe(el);
  }

  get empty(): boolean {
    return this.tables.size === 0;
  }

  add(table: TableSteady): void {
    this.tables.add(table);
    this.sizes.observe(table.body);
  }

  remove(table: TableSteady): void {
    this.tables.delete(table);
    this.sizes.unobserve(table.body);
  }

  close(): void {
    cancelAnimationFrame(this.frame);
    this.sizes.disconnect();
    this.el.removeEventListener("scroll", this.scrolled);
  }

  /** A size changed: asked in the next frame, not from inside the
   *  observer, where a change to the page is late for everything else
   *  that watches a size. */
  private later(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
    });
  }

  /** Each table's rows near what the pane shows now. Nothing is said
   *  while the rows a table has drawn still reach half a pane past both
   *  edges: a table is not told again for every line scrolled. */
  place(): void {
    const box = this.el.getBoundingClientRect();
    const reach = this.el.clientHeight;
    if (!(reach > 0)) return;
    for (const table of this.tables) {
      const rows = table.body.children;
      const all = table.body.getBoundingClientRect();
      let near: Near = null;
      if (rows.length > 0 && all.height > 0 && all.bottom > box.top - reach && all.top < box.bottom + reach) {
        const now = table.near;
        if (now && now.last < rows.length) {
          const first = rowAt(rows, box.top - reach / 2);
          const last = rowAt(rows, box.bottom + reach / 2);
          if (first >= now.first && last <= now.last) continue;
        }
        near = { first: rowAt(rows, box.top - reach), last: rowAt(rows, box.bottom + reach) };
      }
      if (near?.first === table.near?.first && near?.last === table.near?.last) continue;
      table.near = near;
      table.say(near);
    }
  }
}

const panes = new WeakMap<HTMLElement, Pane>();

/** One table's place among its pane's. */
export class TableSteady {
  private at: HTMLElement | null = null;
  /** The rows last said to be near. */
  near: Near = null;

  /** The table's block and its rows; `say` takes the rows that are near
   *  whenever they are others. The pane is looked for from the block up:
   *  inside it the table has a scroller of its own, sideways. */
  constructor(
    private block: HTMLElement,
    readonly body: HTMLElement,
    readonly say: (near: Near) => void,
  ) {}

  /** The pane the table is in now: an editor is made off its page, and can
   *  be moved from one pane to another with its tables. */
  private join(): Pane | null {
    if (this.at?.contains(this.block)) return panes.get(this.at) ?? null;
    this.leave();
    const el = this.block.isConnected ? scrollerOf(this.block) : null;
    if (!el) return null;
    let pane = panes.get(el);
    if (!pane) panes.set(el, (pane = new Pane(el)));
    pane.add(this);
    this.at = el;
    return pane;
  }

  /** The table is no pane's any more (it is gone, or drawn another way):
   *  none of its rows are near. */
  leave(): void {
    if (!this.at) return;
    const pane = panes.get(this.at);
    pane?.remove(this);
    if (pane?.empty) {
      pane.close();
      panes.delete(this.at);
    }
    this.at = null;
    if (!this.near) return;
    this.near = null;
    this.say(null);
  }

  /** The table's rows changed, or how they are laid out: the pane looks
   *  again now, before anything is painted. */
  place(): void {
    this.join()?.place();
  }
}
