// A line break inside a table cell, and an empty cell, in the markdown.
//
// A GFM row is one line, so a cell's line break can only be the tag `<br>`,
// which every renderer of the format shows as one (GitHub, the public pages,
// the iPhone's reader). Milkdown has no such thing: on the way in its
// remark-preserve-empty-line drops every `<br>` it finds ("one<br>two" opens
// as "onetwo"), and on the way out a hard break in a cell is written as a
// space, and an empty cell as `<br />`.
//
//   IN  — `<br>` in a cell becomes a hard break, as the tree is made: a
//         from-markdown transform runs inside `parse`, ahead of every remark
//         transformer, so nothing depends on the order plugins were used in.
//         A cell's last break shows nothing and is dropped, which is also
//         what makes a cell written as `<br />` open empty.
//   OUT — the two cell nodes write a hard break as `<br>` and an empty cell
//         as nothing.

import type { Ctx } from "@milkdown/kit/ctx";
import { Fragment, type Node } from "@milkdown/kit/prose/model";
import { tableCellSchema, tableHeaderSchema } from "@milkdown/kit/preset/gfm";
import { $remark } from "@milkdown/kit/utils";

type Mdast = { type: string; value?: unknown; children?: Mdast[] };

const HARD_BREAK = "hardbreak";
const isBreakTag = (node: Mdast) =>
  node.type === "html" && typeof node.value === "string" && /^<br\s*\/?>$/i.test(node.value.trim());

function breaksIn(node: Mdast): void {
  if (!node.children) return;
  node.children = node.children.map((child) => (isBreakTag(child) ? { type: "break" } : child));
  node.children.forEach(breaksIn);
}

function cellBreaks(node: Mdast): void {
  if (!node.children) return;
  if (node.type !== "tableCell") return node.children.forEach(cellBreaks);
  breaksIn(node);
  while (node.children[node.children.length - 1]?.type === "break") node.children.pop();
}

/** `<br>` in a table cell is a line break. */
export const cellBreaksRemark = $remark("doklinCellBreaks", () =>
  function (this: { data: () => { fromMarkdownExtensions?: unknown[] } }) {
    const data = this.data();
    (data.fromMarkdownExtensions ??= []).push({
      transforms: [
        (tree: Mdast) => {
          cellBreaks(tree);
        },
      ],
    });
  },
);

/** A cell's paragraph as the markdown holds it: every break the tag, none at
 *  the end; null for a cell with nothing in it. A new node each time, so the
 *  serializer may ask twice. */
function written(cell: Node): Node | null {
  const text = cell.firstChild;
  if (!text) return null;
  const kept: Node[] = [];
  text.forEach((child) => kept.push(child));
  while (kept[kept.length - 1]?.type.name === HARD_BREAK) kept.pop();
  if (kept.length === 0) return null;
  const html = cell.type.schema.nodes.html;
  return text.copy(
    Fragment.from(
      kept.map((child) => (child.type.name === HARD_BREAK ? html.create({ value: "<br>" }, null, child.marks) : child)),
    ),
  );
}

/** .config() entry: how the two kinds of cell are written. */
export function configureCellBreaks(ctx: Ctx) {
  for (const cell of [tableCellSchema, tableHeaderSchema]) {
    ctx.update(cell.key, (prev) => (c) => {
      const base = prev(c);
      return {
        ...base,
        toMarkdown: {
          match: base.toMarkdown.match,
          runner: (state, node) => {
            state.openNode("tableCell");
            const text = written(node);
            if (text) state.next(text);
            state.closeNode();
          },
        },
      };
    });
  }
}
