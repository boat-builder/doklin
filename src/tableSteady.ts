// A pane's tables drawn a row at a time (tableFit.ts), held steady on screen.
//
// A row the browser has not drawn yet is taken to be as tall as it was when
// last drawn, or one line. When it is drawn it may turn out taller, and
// everything under it moves down by the difference. Scrolling up through a
// long table, that is every wrapped row coming into view above what is on
// screen. A browser keeps what is on screen in place when something above
// it changes size (scroll anchoring), but WebKit does not when the change
// is a row it now draws: there the page ran away under the wheel, up to
// half as far again as it was scrolled.
//
// So while a table is at a pane's top edge the pane's tables keep the place
// themselves, in every engine alike, and the browser is told not to
// (`overflow-anchor`): two keeping one place would move it twice. One thing
// is held: the first row that reaches under the pane's top edge, by where
// it ends; or, with no table at the edge, the end of the table nearest
// above it, whose last rows are near enough to be drawn. Where that lies in
// what the pane scrolls does not change by scrolling. When it does change,
// something above it changed size, and the pane is scrolled by as much. It
// is asked whenever the pane is scrolled and whenever a table or its note
// changes size, before any of it is painted.
//
// It is a row's end that is held and not its start: the row that grows is
// most often that very row, drawn as its first line comes into view, and
// what it grows by belongs above the edge with the rest of it.

/** The nearest box above an element that scrolls up and down. */
function scrollerOf(el: Element): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const flow = getComputedStyle(at).overflowY;
    if (flow === "auto" || flow === "scroll") return at;
  }
  return null;
}

class Pane {
  /** Each table's rows, and the note they are in. */
  private tables = new Map<HTMLElement, Element | null>();
  private watched = new Map<Element, number>();
  /** What is held in place, a row or all of a table's rows, and where in
   *  what the pane scrolls it ended. */
  private held: { el: Element; y: number } | null = null;
  private sizes = new ResizeObserver(() => this.settle());
  private scrolled = () => this.settle();

  constructor(private el: HTMLElement) {
    el.addEventListener("scroll", this.scrolled, { passive: true });
  }

  get empty(): boolean {
    return this.tables.size === 0;
  }

  add(body: HTMLElement): void {
    if (this.tables.has(body)) return;
    const note = body.closest(".ProseMirror");
    this.tables.set(body, note);
    for (const el of note ? [body, note] : [body]) {
      const count = this.watched.get(el) ?? 0;
      if (count === 0) this.sizes.observe(el);
      this.watched.set(el, count + 1);
    }
  }

  remove(body: HTMLElement): void {
    if (!this.tables.has(body)) return;
    const note = this.tables.get(body);
    this.tables.delete(body);
    for (const el of note ? [body, note] : [body]) {
      const count = (this.watched.get(el) ?? 1) - 1;
      if (count === 0) {
        this.sizes.unobserve(el);
        this.watched.delete(el);
      } else this.watched.set(el, count);
    }
    if (this.held && (this.held.el === body || this.held.el.parentElement === body)) this.hold(null);
  }

  close(): void {
    this.hold(null);
    this.sizes.disconnect();
    this.el.removeEventListener("scroll", this.scrolled);
  }

  /** Nothing is held until the pane is asked again: what it shows was laid
   *  out another way (a sheet shown, or put away). */
  forget(): void {
    this.hold(null);
  }

  private hold(held: { el: Element; y: number } | null): void {
    // The browser keeps the place only while the tables do not.
    if (!held !== !this.held) this.el.style.overflowAnchor = held ? "none" : "";
    this.held = held;
  }

  /** Where an element ends in what the pane scrolls. */
  private end(el: Element, top: number): number {
    return el.getBoundingClientRect().bottom - top + this.el.scrollTop;
  }

  /** What is at the pane's top edge now. */
  private note(): void {
    const top = this.el.getBoundingClientRect().top;
    const near = top - this.el.clientHeight;
    let above: { el: Element; bottom: number } | null = null;
    for (const body of this.tables.keys()) {
      const box = body.getBoundingClientRect();
      // All of it under the edge: nothing of it can push what is on screen.
      if (box.top >= top || box.height === 0) continue;
      if (box.bottom <= top) {
        if (box.bottom > near && (!above || box.bottom > above.bottom)) above = { el: body, bottom: box.bottom };
        continue;
      }
      const rows = body.children;
      let low = 0;
      let high = rows.length - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (rows[mid].getBoundingClientRect().bottom > top) high = mid;
        else low = mid + 1;
      }
      const row = rows[low];
      if (row) {
        this.hold({ el: row, y: this.end(row, top) });
        return;
      }
    }
    this.hold(above && { el: above.el, y: above.bottom - top + this.el.scrollTop });
  }

  /** What was held is put back where it was, and the pane asked again. */
  private settle(): void {
    const held = this.held;
    if (held?.el.isConnected) {
      const moved = this.end(held.el, this.el.getBoundingClientRect().top) - held.y;
      (window as unknown as { __st: unknown[] }).__st?.push(["settle", Math.round(moved), Math.round(this.el.scrollTop), held.el.parentElement ? [...held.el.parentElement.children].indexOf(held.el) : -1]);
      if (Math.abs(moved) >= 1) this.el.scrollTop += moved;
    } else (window as unknown as { __st: unknown[] }).__st?.push(["settle with nothing held", this.tables.size]);
    this.note();
  }
}

const panes = new WeakMap<HTMLElement, Pane>();

/** One table's place among its pane's. */
export class TableSteady {
  private at: HTMLElement | null = null;

  /** The table's block, and its rows. The pane is looked for from the
   *  block up: inside it the table has a scroller of its own, sideways. */
  constructor(
    private block: HTMLElement,
    private body: HTMLElement,
  ) {}

  /** The pane the table is in now: an editor is made off its page, and can
   *  be moved from one pane to another with its tables. Asked at every fit. */
  join(): void {
    if (this.at?.contains(this.body)) return;
    this.leave();
    const el = this.block.isConnected ? scrollerOf(this.block) : null;
    if (!el) return;
    let pane = panes.get(el);
    if (!pane) panes.set(el, (pane = new Pane(el)));
    pane.add(this.body);
    this.at = el;
  }

  leave(): void {
    if (!this.at) return;
    const pane = panes.get(this.at);
    pane?.remove(this.body);
    if (pane?.empty) {
      pane.close();
      panes.delete(this.at);
    }
    this.at = null;
  }

  forget(): void {
    if (this.at) panes.get(this.at)?.forget();
  }
}
