// A table's colours on the page of an editor.
//
// A row says its colour on its own element and a cell on its own
// (tableMarkdown.ts), and styles/table.css tints them from there. Two
// things are the table's to say, and its block says them:
//
// - that it is striped (`data-striped`);
// - its columns' colours. A column's colour is said once, in its header
//   cell, and a cell under it knows nothing of it. Nothing here goes down
//   the column to tell each cell: in a table of thousands of rows that is
//   a walk for every change (as a column's width would be, tableFit.ts).
//   The table has one style rule a coloured column instead, which says the
//   colour of the nth cell of each of its rows, and the browser finds the
//   cells. The rules are a stylesheet of the table's own, which the page
//   adopts while the table has a coloured column: they are no element's
//   style, so nothing of them is in the document, and they are gone with
//   the table.
//
// How strong each tint is against the others is styles/table.css's
// ("Colour"): a column's rule is written to weigh what a stripe's does.

import type { Node } from "@milkdown/kit/prose/model";
import { STRIPED_ATTR, colourNamed } from "./tableColour";

/** On the block of a table with a coloured column: the name its rules know
 *  it by. */
const TINTS_ATTR = "data-tints";

let made = 0;

export class TableTints {
  private name = `t${++made}`;
  private sheet: CSSStyleSheet | null = null;
  private rules = "";

  constructor(private block: HTMLElement) {}

  /** The table as it is now. */
  show(table: Node): void {
    this.block.toggleAttribute(STRIPED_ATTR, table.attrs.striped === true);
    const rules: string[] = [];
    table.firstChild?.forEach((cell, _at, column) => {
      const colour = colourNamed(cell.attrs.column as string | null);
      if (!colour) return;
      rules.push(
        `.milkdown .ProseMirror .dk-table:where([${TINTS_ATTR}="${this.name}"]) :where(tr, .dk-table-head-row) > :where(:nth-child(${column + 1})) ` +
          `{ background-image: linear-gradient(var(--table-${colour}), var(--table-${colour})); }`,
      );
    });
    const css = rules.join("\n");
    if (css === this.rules) return;
    this.rules = css;
    if (css === "") return this.drop();
    if (!this.sheet) {
      this.sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.sheet];
      this.block.setAttribute(TINTS_ATTR, this.name);
    }
    this.sheet.replaceSync(css);
  }

  destroy(): void {
    this.rules = "";
    this.drop();
  }

  private drop(): void {
    const sheet = this.sheet;
    if (!sheet) return;
    this.sheet = null;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
    this.block.removeAttribute(TINTS_ATTR);
  }
}
