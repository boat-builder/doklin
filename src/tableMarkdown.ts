// A table in the note's markdown: what Milkdown's reading and writing of
// one lacks.
//
// A line break in a cell, and an empty cell. A GFM row is one line, so a
// cell's line break can only be the tag `<br>`, which every renderer of the
// format shows as one (GitHub, the public pages, the iPhone's reader).
// Milkdown has no such thing: on the way in its remark-preserve-empty-line
// drops every `<br>` it finds ("one<br>two" opens as "onetwo"), and on the
// way out a hard break in a cell is written as a space, and an empty cell
// as `<br />`.
//
// Colours. A table's colours and its stripes are comments in its cells
// (tableColour.ts says how they are spelled and which wins). In the editor
// a comment is not text: it is taken out of its cell and what it says is
// kept on the node it is about, so a colour goes with its row through a
// sort, a move or a copy, and no caret ever stands in a comment. The table
// says `striped` and what of it is `frozen` in a sheet, a row its `colour`,
// a cell its `colour`, and a cell of the header row its `column`'s.
//
//   IN  — as the tree is made: a from-markdown transform runs inside
//         `parse`, ahead of every remark transformer, so nothing depends on
//         the order plugins were used in. Each table's markers are taken
//         out of its cells, with the space that set them off from the
//         words, and what they come to is said on the table, its rows and
//         its cells, which the schema's readers below make attributes of.
//         Then `<br>` in a cell becomes a hard break. A cell's last break
//         shows nothing and is dropped, which is also what makes a cell
//         written as `<br />` open empty.
//   OUT — the table is written whole by one runner, since where a comment
//         goes is the table's to say: a row's in the row's first cell, the
//         table's own in the header row's first. A hard break is written as
//         `<br>`, an empty cell as nothing, and a cell's comments after its
//         words.
//
// How a table is spelled is the file's (src/asWritten.ts): `aligned` when
// every row of it ran to the same column as read (remark's padded way),
// else compact, one `| a | b |` line a row. A row still as read is written
// as its line, unless it is the header row and the table's own comments
// changed.

import type { Ctx } from "@milkdown/kit/ctx";
import { Fragment, type Node, type NodeSpec, type TagParseRule } from "@milkdown/kit/prose/model";
import {
  tableCellSchema,
  tableHeaderRowSchema,
  tableHeaderSchema,
  tableRowSchema,
  tableSchema,
} from "@milkdown/kit/preset/gfm";
import type { MarkdownNode, SerializerState } from "@milkdown/kit/transformer";
import { $remark } from "@milkdown/kit/utils";
import { rowAsRead } from "./asWritten";
import {
  COLOUR_ATTR,
  COLUMN_ATTR,
  FROZEN,
  FROZEN_ATTR,
  NOT_FROZEN,
  STRIPED_ATTR,
  colourNamed,
  frozenSaid,
  frozenWords,
  readMark,
  tableColours,
  writeMark,
  type ColourMark,
  type TableColour,
} from "./tableColour";

type Mdast = { type: string; value?: unknown; children?: Mdast[]; [said: string]: unknown };

const colourOn = (dom: HTMLElement, name: string): TableColour | null => colourNamed(dom.getAttribute(name));

/* ---------- IN ---------- */

const HARD_BREAK = "hardbreak";
const isBreakTag = (node: Mdast) =>
  node.type === "html" && typeof node.value === "string" && /^<br\s*\/?>$/i.test(node.value.trim());
const isText = (node: Mdast | undefined): node is Mdast & { value: string } =>
  node?.type === "text" && typeof node.value === "string";

function breaksIn(node: Mdast): void {
  if (!node.children) return;
  node.children = node.children.map((child) => (isBreakTag(child) ? { type: "break" } : child));
  node.children.forEach(breaksIn);
}

function cellBreaks(cell: Mdast): void {
  if (!cell.children) return;
  breaksIn(cell);
  while (cell.children[cell.children.length - 1]?.type === "break") cell.children.pop();
}

/** The markers in what a cell holds, taken out of it into `said` in the
 *  order they were written, each with the space before it (after it, for
 *  one the cell starts with). What held nothing but a marker goes too. */
function takeMarks(node: Mdast, header: boolean, said: ColourMark[]): void {
  if (!node.children) return;
  const kept: Mdast[] = [];
  // A marker was just taken from the start: what follows starts the cell.
  let first = false;
  for (const child of node.children) {
    const mark = child.type === "html" && typeof child.value === "string" ? readMark(child.value, header) : null;
    if (mark) {
      said.push(mark);
      const before = kept[kept.length - 1];
      if (isText(before)) {
        before.value = before.value.replace(/[ \t]+$/, "");
        if (before.value === "") kept.pop();
      }
      first = kept.length === 0;
      continue;
    }
    if (first && isText(child)) {
      child.value = child.value.replace(/^[ \t]+/, "");
      if (child.value === "") continue;
    }
    first = false;
    if (child.children && child.children.length > 0) {
      takeMarks(child, header, said);
      if (child.children.length === 0) continue;
    }
    kept.push(child);
  }
  node.children = kept;
}

type Span = { start?: { column?: number }; end?: { column?: number } };

/** Whether a table's rows, as read, all start and end at the same columns:
 *  a table written padded, its pipes in line. Two rows at least. */
function alignedAsRead(rows: Mdast[]): boolean {
  const spans = rows.map((row) => row.position as Span | undefined);
  const [first] = spans;
  return (
    spans.length > 1 &&
    spans.every(
      (span) =>
        typeof span?.start?.column === "number" &&
        span.start.column === first?.start?.column &&
        typeof span.end?.column === "number" &&
        span.end.column === first?.end?.column,
    )
  );
}

/** One table as the editor reads it. */
function readTable(table: Mdast): void {
  const rows = table.children ?? [];
  const marks = rows.map((row, r) =>
    (row.children ?? []).map((cell) => {
      const said: ColourMark[] = [];
      takeMarks(cell, r === 0, said);
      cellBreaks(cell);
      return said;
    }),
  );
  const colours = tableColours(marks);
  table.striped = colours.striped;
  table.frozen = colours.frozen;
  table.aligned = alignedAsRead(rows);
  rows.forEach((row, r) => {
    row.colour = colours.rows[r];
    (row.children ?? []).forEach((cell, c) => {
      cell.colour = colours.cells[r][c];
      if (r === 0) cell.column = colours.columns[c];
    });
  });
}

function readTables(node: Mdast): void {
  if (node.type === "table") return readTable(node);
  node.children?.forEach(readTables);
}

/** A table's cells as the editor holds them: no comment that says a
 *  colour, and `<br>` a line break. */
export const tableMarkdownRemark = $remark("doklinTableMarkdown", () =>
  function (this: { data: () => { fromMarkdownExtensions?: unknown[] } }) {
    const data = this.data();
    (data.fromMarkdownExtensions ??= []).push({
      transforms: [
        (tree: Mdast) => {
          readTables(tree);
        },
      ],
    });
  },
);

/* ---------- OUT ---------- */

/** A cell's paragraph as the markdown holds it: every break the tag, none
 *  at the end, and the cell's comments (`marks`) after its words; null for
 *  a cell with nothing to say. A new node each time, so the serializer may
 *  ask twice. */
function written(cell: Node, marks: string[]): Node | null {
  const schema = cell.type.schema;
  const kept: Node[] = [];
  cell.firstChild?.forEach((child) => kept.push(child));
  while (kept[kept.length - 1]?.type.name === HARD_BREAK) kept.pop();
  if (kept.length === 0 && marks.length === 0) return null;
  const html = schema.nodes.html;
  const said = kept.map((child) => (child.type.name === HARD_BREAK ? html.create({ value: "<br>" }, null, child.marks) : child));
  if (marks.length > 0) {
    if (said.length > 0) said.push(schema.text(" "));
    said.push(html.create({ value: marks.join(" ") }));
  }
  return (cell.firstChild ?? schema.nodes.paragraph.create()).copy(Fragment.from(said));
}

/** The comments the cell at `row` and `column` holds, the widest first. */
function marksAt(table: Node, row: Node, cell: Node, r: number, c: number): string[] {
  const said: ColourMark[] = [];
  if (r === 0 && c === 0) {
    if (table.attrs.striped === true) said.push({ kind: "table", striped: true });
    const frozen = frozenSaid(table.attrs.frozen);
    for (const of of FROZEN) if (frozen[of]) said.push({ kind: "freeze", of });
  }
  const ofRow = colourNamed(row.attrs.colour as string | null);
  if (c === 0 && ofRow) said.push({ kind: "row", colour: ofRow });
  const ofColumn = r === 0 ? colourNamed(cell.attrs.column as string | null) : null;
  if (ofColumn) said.push({ kind: "column", colour: ofColumn });
  const own = colourNamed(cell.attrs.colour as string | null);
  if (own) said.push({ kind: "cell", colour: own });
  return said.map(writeMark);
}

/** Whether two tables say the same of themselves: striped, and frozen. */
function sameTableMarks(a: Node, b: Node): boolean {
  const fa = frozenSaid(a.attrs.frozen);
  const fb = frozenSaid(b.attrs.frozen);
  return a.attrs.striped === b.attrs.striped && FROZEN.every((of) => fa[of] === fb[of]);
}

function writeTable(state: SerializerState, table: Node): void {
  const header = table.firstChild;
  if (!header) return;
  const align: (string | null)[] = [];
  header.forEach((cell) => align.push(cell.attrs.alignment as string | null));
  state.openNode("table", undefined, { align, aligned: table.attrs.aligned === true });
  table.forEach((row, _at, r) => {
    // A row of no cells is none: remark has nothing to write for it.
    if (row.childCount === 0) return;
    // The header row's line holds the table's own comments too.
    const read = rowAsRead(table, r);
    const asRead = read && (r > 0 || sameTableMarks(read.table.node, table)) ? read : null;
    state.openNode("tableRow", undefined, { ...(r === 0 ? { isHeader: true } : {}), ...(asRead ? { asRead } : {}) } as never);
    row.forEach((cell, _in, c) => {
      state.openNode("tableCell");
      const text = written(cell, marksAt(table, row, cell, r, c));
      if (text) state.next(text);
      state.closeNode();
    });
    state.closeNode();
  });
  state.closeNode();
}

/* ---------- The schema ---------- */

/** Parse rules that also read what `more` finds on the element. */
const reading = (rules: readonly TagParseRule[] | undefined, more: (dom: HTMLElement) => Record<string, unknown>): TagParseRule[] =>
  (rules ?? []).map((rule) => ({
    ...rule,
    getAttrs: (dom: HTMLElement) => {
      const own = rule.getAttrs ? rule.getAttrs(dom) : null;
      return own === false ? false : { ...own, ...more(dom) };
    },
  }));

const element = (spec: NodeSpec, node: Node): [string, Record<string, unknown>] => {
  const made = spec.toDOM?.(node) as unknown as [string, unknown];
  const attrs = made[1] && typeof made[1] === "object" && !Array.isArray(made[1]) ? (made[1] as Record<string, unknown>) : {};
  return [made[0], attrs];
};

/** .config() entry: what a table, a row and a cell say of colour, what a
 *  table says is frozen, and how a table is read from the tree and written
 *  to it. */
export function configureTableMarkdown(ctx: Ctx) {
  ctx.update(tableSchema.key, (prev) => (c) => {
    const base = prev(c);
    return {
      ...base,
      attrs: { ...base.attrs, striped: { default: false }, frozen: { default: NOT_FROZEN }, aligned: { default: false } },
      parseDOM: reading(base.parseDOM as TagParseRule[], (dom) => ({
        striped: dom.hasAttribute(STRIPED_ATTR),
        frozen: frozenSaid(dom.getAttribute(FROZEN_ATTR) ?? ""),
      })),
      toDOM: (node) => {
        const frozen = frozenWords(frozenSaid(node.attrs.frozen));
        const says = { ...(node.attrs.striped === true ? { [STRIPED_ATTR]: "" } : {}), ...(frozen ? { [FROZEN_ATTR]: frozen } : {}) };
        return ["table", says, ["tbody", 0]];
      },
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          const align = node.align as (string | null)[];
          const rows = (node.children as MarkdownNode[]).map((row, i) => ({ ...row, align, isHeader: i === 0 }));
          state
            .openNode(type, { striped: node.striped === true, frozen: frozenSaid(node.frozen), aligned: node.aligned === true })
            .next(rows)
            .closeNode();
        },
      },
      toMarkdown: { match: base.toMarkdown.match, runner: writeTable },
    };
  });

  for (const row of [tableHeaderRowSchema, tableRowSchema]) {
    ctx.update(row.key, (prev) => (c) => {
      const base = prev(c);
      return {
        ...base,
        attrs: { ...base.attrs, colour: { default: null } },
        parseDOM: reading(base.parseDOM as TagParseRule[], (dom) => ({ colour: colourOn(dom, COLOUR_ATTR) })),
        toDOM: (node) => {
          const [tag, attrs] = element(base, node);
          const colour = colourNamed(node.attrs.colour as string | null);
          return [tag, colour ? { ...attrs, [COLOUR_ATTR]: colour } : attrs, 0];
        },
        parseMarkdown: {
          match: base.parseMarkdown.match,
          runner: (state, node, type) => {
            const align = node.align as (string | null)[];
            const cells = (node.children as MarkdownNode[]).map((cell, i) => ({ ...cell, align: align[i], isHeader: node.isHeader }));
            state.openNode(type, { colour: colourNamed(node.colour as string | null) }).next(cells).closeNode();
          },
        },
      };
    });
  }

  for (const cell of [tableCellSchema, tableHeaderSchema]) {
    const header = cell === tableHeaderSchema;
    ctx.update(cell.key, (prev) => (c) => {
      const base = prev(c);
      return {
        ...base,
        attrs: { ...base.attrs, colour: { default: null }, ...(header ? { column: { default: null } } : {}) },
        parseDOM: reading(base.parseDOM as TagParseRule[], (dom) => ({
          colour: colourOn(dom, COLOUR_ATTR),
          ...(header ? { column: colourOn(dom, COLUMN_ATTR) } : {}),
        })),
        toDOM: (node) => {
          const [tag, attrs] = element(base, node);
          const colour = colourNamed(node.attrs.colour as string | null);
          const column = header ? colourNamed(node.attrs.column as string | null) : null;
          return [tag, { ...attrs, ...(colour ? { [COLOUR_ATTR]: colour } : {}), ...(column ? { [COLUMN_ATTR]: column } : {}) }, 0];
        },
        parseMarkdown: {
          match: base.parseMarkdown.match,
          runner: (state, node, type) => {
            state
              .openNode(type, {
                alignment: node.align as string,
                colour: colourNamed(node.colour as string | null),
                ...(header ? { column: colourNamed(node.column as string | null) } : {}),
              })
              .openNode(state.schema.nodes.paragraph)
              .next(node.children)
              .closeNode()
              .closeNode();
          },
        },
      };
    });
  }
}
