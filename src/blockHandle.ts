// Where Crepe's block handle (the + that adds a line under a block, and the
// grip that selects the block whole or drags it somewhere else) stands, in
// the Mac's editor and the browser's: beside what shows of the block, never
// over it.
//
// Crepe stands it beside the block's element, which is what shows of most
// blocks. Not of a table: its element is the text's column, while the table
// itself may have grown into the margins (tablePane.ts), and the element's
// top is the room over the table that its column grips stand in. Beside
// that the handle lay on the table, on its top edge, and on its bottom edge
// once the top had gone past the pane's (Crepe's placement turns over to a
// block's end where its start is out of view). So a table's handle stands
// beside the table's own left edge, centred on its first row, as a line of
// text has its handle beside it. The margin a table grows into keeps the
// lane clear where the handle stands (`--dk-table-clear-left`, App.css).
//
// The handle stands in the note's side padding, at every window size: what
// it reaches (`besideGap` and the size App.css gives its two buttons) is
// less than that padding (`--doc-side`), so the pane's edge never cuts it.

import type { DeriveContext } from "@milkdown/kit/plugin/block";
import { TABLE_BLOCK, TABLE_ROOM } from "./tableCells";

/** How far the handle stands from what it is beside: Crepe's `getOffset`.
 *  A table's row grip stands 8px out from the table's edge, and the
 *  handle clears it. */
export const besideGap = (): number => 12;

/** The box the handle stands beside: Crepe's `getPosition`. */
export function besideBlock({ active, blockDom }: DeriveContext): DOMRect {
  const block = active.el;
  if (block.classList.contains(TABLE_BLOCK)) {
    const room = block.querySelector(`:scope > .${TABLE_ROOM}`);
    const first = block.querySelector("table")?.rows[0];
    if (room && first) {
      const edge = room.getBoundingClientRect();
      const row = first.getBoundingClientRect();
      // As high as the handle and centred on the row: placed at this box's
      // start or at its end, the handle is in the same place.
      const high = blockDom.getBoundingClientRect().height;
      return new DOMRect(edge.left, row.top + (row.height - high) / 2, edge.width, high);
    }
  }
  return block.getBoundingClientRect();
}
