// Entry for the standalone tables module a domain serves at
// /__web/<tag>/tables.js. scripts/bundle-worker.mjs builds it into one ES
// module and writes it into the web directory Cloudflare serves beside the
// worker. A public page with a table names it in a script tag, and it keeps
// each table's header row in view while the table's rows are read.
//
// The page cannot do that by itself. A table scrolls sideways inside a box
// of its own, and what is in a box that scrolls sticks to that box, which
// never scrolls up or down: a header row told to stick would stay where it
// is. So a copy of the row lies over the table, outside the box that
// scrolls, in the block the worker draws every table in (`dk-table-block`
// around `dk-table-scroll`, cloud-worker/src/render.ts, whose styles lay
// the two out: change both).
// The copy sticks by the page's own layout, so it moves with the scroll and
// never a frame behind it, and leaves with the end of its table. This
// module makes the copy, with the columns as wide as the page laid them out,
// shows it once the row itself is past the top of the window, and moves it
// sideways with the table. With scripts off a table is read as it always
// was.
//
// It is one of the three scripts a public page runs: the page's policy names
// their addresses (cloud-worker/src/public.ts) and refuses every script
// written into a page. Browser code: typechecked with the app, never bundled
// into it.

/** What lies over a table: the box that sticks and is cut off at the
 *  table's sides (the page's styles), with the copy in it. */
const OVER = "dk-table-over";
/** On it while the header row itself is past the top of the window. */
const STUCK = "is-stuck";

type Kept = {
  table: HTMLTableElement;
  /** The header row copied. */
  row: HTMLTableRowElement;
  /** What scrolls the table sideways. */
  scroller: HTMLElement;
  over: HTMLElement;
  /** The copy: a table of the one row. */
  copy: HTMLTableElement | null;
  /** The columns' widths the copy was last made with. */
  drawn: string;
};

const kept = new Map<Element, Kept>();

/** The copy, made again when the page lays the columns out another way (a
 *  font arrives, the window is another width): a table of the header row
 *  alone, each column as wide as the row's own cell is now. */
function draw(one: Kept): void {
  const widths = [...one.row.cells].map((cell) => cell.getBoundingClientRect().width);
  const drawn = widths.join(" ");
  if (drawn === one.drawn) return;
  one.drawn = drawn;
  const head = one.table.tHead;
  if (!head) return;
  // The table's own element without what it holds: its classes, so the
  // page's rules for a table and its cells are the copy's too.
  const copy = one.table.cloneNode(false) as HTMLTableElement;
  copy.removeAttribute("id");
  const columns = document.createElement("colgroup");
  for (const width of widths) {
    const column = document.createElement("col");
    column.style.width = `${width}px`;
    columns.append(column);
  }
  copy.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`;
  copy.append(columns, head.cloneNode(true));
  one.copy = copy;
  one.over.replaceChildren(copy);
  along(one);
}

/** The copy is as far along sideways as its table. */
function along(one: Kept): void {
  if (!one.copy) return;
  const at = one.scroller.scrollLeft;
  one.copy.style.transform = at ? `translateX(${-at}px)` : "";
}

// A table's block crosses the top of the window, or no longer does: its
// header row is past the top with rows still to read, or back in view, or
// the whole table is gone by. Asked of the page's own layout (a line at the
// top of the window), not worked out on every scroll.
const tops = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) kept.get(entry.target)?.over.classList.toggle(STUCK, entry.isIntersecting);
  },
  { rootMargin: "0px 0px -100% 0px", threshold: 0 },
);

// A table, or a cell of its header row, is another size.
const sizes = new ResizeObserver((entries) => {
  const changed = new Set<Kept>();
  for (const entry of entries) {
    const one = kept.get(entry.target) ?? kept.get(entry.target.closest(".dk-table-block") ?? entry.target);
    if (one) changed.add(one);
  }
  for (const one of changed) draw(one);
});

for (const block of document.querySelectorAll<HTMLElement>(".dk-table-block")) {
  const scroller = block.querySelector<HTMLElement>(":scope > .dk-table-scroll");
  const table = scroller?.querySelector("table");
  const row = table?.tHead?.rows[0];
  // A table of a header row alone has no rows to read under it.
  if (!scroller || !table || !row || !table.tBodies[0]?.rows.length) continue;
  const over = document.createElement("div");
  over.className = OVER;
  // For the eye alone: the row itself is what is read out, and what a
  // search of the page finds.
  over.setAttribute("aria-hidden", "true");
  over.inert = true;
  block.append(over);
  const one: Kept = { table, row, scroller, over, copy: null, drawn: "" };
  kept.set(block, one);
  draw(one);
  one.scroller.addEventListener("scroll", () => along(one), { passive: true });
  sizes.observe(block);
  for (const cell of row.cells) sizes.observe(cell);
  tops.observe(block);
}

// For a driver to wait on.
document.documentElement.dataset.tables = String(kept.size);
