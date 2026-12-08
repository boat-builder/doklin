// The colours of a table, its stripes, and what of it a sheet keeps in
// view, as the note's markdown holds them: a hidden comment in the cell
// that says so.
//
//   | Task <!-- table: striped -->        | Status <!-- column: yellow --> |
//   | ----------------------------------- | ------------------------------ |
//   | Billing migration <!-- row: red --> | At risk                        |
//   | Help centre articles                | Done <!-- cell: green -->      |
//
//   row: <colour>      the row the comment is in, whichever cell holds it
//   column: <colour>   the column, said in its header cell
//   cell: <colour>     the cell
//   table: striped     the table, said in a cell of its header row
//   freeze: header     the table's header row stays in view while the table,
//                      open as a sheet, is scrolled down; said in a cell of
//                      the header row
//   freeze: column     its first column stays in view while the sheet is
//                      scrolled sideways; said in a cell of the header row
//
// GitHub and every other reader of the format show nothing for a comment,
// and an agent reads and writes one as it does any other text. Nothing of
// a colour is anywhere else: not beside the note, and no command sets one.
// So a colour goes where its row, column or cell goes, through any edit
// made anywhere, and is gone only when its comment is. What a sheet keeps
// in view is the table's the same way: everyone who opens the table as a
// sheet sees it so. Only a sheet freezes anything: a note, a public page
// and the iPhone's reader take the comment out and draw the table as they
// draw any other.
//
// Reading is forgiving and writing is not. A marker is read whatever its
// spacing and case, and `gray` is grey. It is written one way (`writeMark`),
// at the end of its cell: a row's in the row's first cell, and the table's
// (its stripes, then what is frozen: the header row, then the column) in
// the first cell of the header row. A cell that says several says the
// widest first: the table's, the row's, the column's, the cell's.
//
// A comment that names another kind, a colour the palette has not, or
// something else to freeze, is no marker, and neither is a column's or the
// table's outside the header row: it stays in the text as it was written
// and does nothing. Where a row says two colours the first one read stands,
// and so for a cell and for a column.
//
// Three places read a table and must agree: the editor
// (tableMarkdown.ts), a public page (cloud-worker/src/render.ts) and the
// iPhone's reader (ios/DoklinKit, Markdown/TableColour.swift: change both).
// verify-harness/table-colour-fixture.json holds each of them to the same
// answers. Pure, so it is tested without an editor
// (verify-harness/table-colour.test.mjs).

/** The palette, by the names a marker says. No blue: a tint is never
 *  taken for the selection's wash. */
export const TABLE_COLOURS = ["grey", "red", "orange", "yellow", "green", "teal", "purple", "pink"] as const;
export type TableColour = (typeof TABLE_COLOURS)[number];

/** What an element of a drawn table says of colour. In an editor, where a
 *  table changes: a row its colour and a cell its own, a cell of the header
 *  row its column's, and the table's block that it is striped. On a public
 *  page, drawn once: each cell what it is drawn in, its colour or that its
 *  row is one of a striped table's darker ones. */
export const COLOUR_ATTR = "data-colour";
export const COLUMN_ATTR = "data-column";
export const STRIPED_ATTR = "data-striped";
/** What a table's element says a sheet of it keeps in view: the words of
 *  `FROZEN` that hold, with a space between. */
export const FROZEN_ATTR = "data-frozen";

/** What of a table a sheet can keep in view: its header row, and its
 *  first column. In the order a table says them. */
export const FROZEN = ["header", "column"] as const;
export type Frozen = (typeof FROZEN)[number];
/** Which of them a table has kept in view. */
export type FrozenSet = Readonly<Record<Frozen, boolean>>;
export const NOT_FROZEN: FrozenSet = { header: false, column: false };

/** What something says is frozen, read whatever it is: a table's record of
 *  it, or the words an element says (`FROZEN_ATTR`). */
export function frozenSaid(said: unknown): FrozenSet {
  if (typeof said === "string") {
    const words = said.toLowerCase().split(/\s+/);
    return { header: words.includes("header"), column: words.includes("column") };
  }
  const record = said && typeof said === "object" ? (said as Partial<Record<Frozen, unknown>>) : {};
  return { header: record.header === true, column: record.column === true };
}

/** The same as an element says it; null for nothing frozen. */
export const frozenWords = (frozen: FrozenSet): string | null => FROZEN.filter((of) => frozen[of]).join(" ") || null;

/** What one marker says. */
export type ColourMark =
  | { kind: "row" | "column" | "cell"; colour: TableColour }
  | { kind: "table"; striped: true }
  | { kind: "freeze"; of: Frozen };

const MARK = /^<!--\s*(row|column|cell|table|freeze)\s*:\s*([a-z]+)\s*-->$/i;

/** The colour a name says, whatever its case, and `gray` for grey; null for
 *  any other word. */
export const colourNamed = (name: string | null | undefined): TableColour | null => {
  const word = (name ?? "").toLowerCase();
  const said = word === "gray" ? "grey" : word;
  return (TABLE_COLOURS as readonly string[]).includes(said) ? (said as TableColour) : null;
};

/** A piece of a cell's html read as a marker; null when it is anything
 *  else. `header`: the cell is in the header row, where a column's and the
 *  table's are said. */
export function readMark(html: string, header: boolean): ColourMark | null {
  const found = MARK.exec(html.trim());
  if (!found) return null;
  const kind = found[1].toLowerCase();
  const value = found[2].toLowerCase();
  if (kind === "table") return header && value === "striped" ? { kind: "table", striped: true } : null;
  if (kind === "freeze") return header && (FROZEN as readonly string[]).includes(value) ? { kind: "freeze", of: value as Frozen } : null;
  if (kind === "column" && !header) return null;
  const colour = colourNamed(value);
  return colour && { kind: kind as "row" | "column" | "cell", colour };
}

/** A marker as it is written. */
export function writeMark(mark: ColourMark): string {
  if (mark.kind === "table") return "<!-- table: striped -->";
  return mark.kind === "freeze" ? `<!-- freeze: ${mark.of} -->` : `<!-- ${mark.kind}: ${mark.colour} -->`;
}

/** What a table's markers come to. Rows are counted with the header row,
 *  which is row 0. */
export type TableColours = {
  striped: boolean;
  /** What a sheet of the table keeps in view. */
  frozen: Record<Frozen, boolean>;
  /** A column's own colour, by column. */
  columns: (TableColour | null)[];
  /** A row's own colour, by row. */
  rows: (TableColour | null)[];
  /** A cell's own colour, by row and column. */
  cells: (TableColour | null)[][];
};

/** A table's colours from the markers read in each of its cells:
 *  `marks[row][column]` in the order they were written. */
export function tableColours(marks: ColourMark[][][]): TableColours {
  const width = Math.max(0, ...marks.map((row) => row.length));
  const colours: TableColours = {
    striped: false,
    frozen: { header: false, column: false },
    columns: Array.from({ length: width }, () => null),
    rows: marks.map(() => null),
    cells: marks.map((row) => row.map(() => null)),
  };
  marks.forEach((row, r) =>
    row.forEach((cell, c) => {
      for (const mark of cell) {
        if (mark.kind === "table") colours.striped = true;
        else if (mark.kind === "freeze") colours.frozen[mark.of] = true;
        else if (mark.kind === "row") colours.rows[r] ??= mark.colour;
        else if (mark.kind === "column") colours.columns[c] ??= mark.colour;
        else colours.cells[r][c] ??= mark.colour;
      }
    }),
  );
  return colours;
}

/** The colour a cell is drawn in: its own, else its row's, else its
 *  column's (the header cell is of its column); null for none. Stripes are
 *  under every colour, and the reader's own to draw (`striped`). */
export function colourAt(colours: TableColours, row: number, column: number): TableColour | null {
  return colours.cells[row]?.[column] ?? colours.rows[row] ?? colours.columns[column] ?? null;
}

/** Whether a row is one of the darker ones of a striped table: every
 *  second row under the header row, from the second. */
export const striped = (colours: TableColours, row: number): boolean => colours.striped && row > 0 && row % 2 === 0;
