// Classes the stylesheet goes by where it would otherwise count the
// editor's children: `dk-first-block` on the note's first block, which sits
// flush with the top of the page, and `dk-heading` on every heading, whose
// next block sits flush under it (src/App.css, and the iPhone's
// src/ios-editor/editor.css). A named block's part (viewSections.ts) is
// the editor's child in its place: it carries the class beside the block
// it holds, and the stylesheet steps into it.
//
// They are classes because of the drawn caret, which is an element put in as
// the document's first child whenever the selection is a caret and taken out
// when it is not. A rule that counts the editor's children past it
// (`:nth-child(1 of …)`), or one that goes by a neighbour's tag alone
// (`h2 + *`), has the browser restyle every block after a child that comes
// or goes: the whole note, each time a selection starts or stops being a
// caret.
import type { Ctx } from "@milkdown/kit/ctx";
import { headingAttr } from "@milkdown/kit/preset/commonmark";
import type { Node } from "@milkdown/kit/prose/model";
import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { LEAD, PART, SECTION } from "./viewSections";

/** What holds the note's first block as its own first child. */
const HOLDS_FIRST = new Set([PART, LEAD, SECTION]);

export const firstBlockPlugin = $prose(() => {
  // Kept for as long as the first block is the same node: so are its place
  // and its size.
  let kept: { first: Node; set: DecorationSet } | null = null;
  return new Plugin({
    props: {
      decorations(state) {
        const first = state.doc.firstChild;
        if (!first) return null;
        if (kept?.first !== first) {
          // A named block (viewSections.ts): its part is the first child,
          // and the block in it is the first block too. In a folded note,
          // so is the first block in the lead or the first section (its
          // heading), and in a part there.
          const marks: Decoration[] = [];
          let node: Node | null = first;
          for (let pos = 0; node; ) {
            marks.push(Decoration.node(pos, pos + node.nodeSize, { class: "dk-first-block" }));
            if (!HOLDS_FIRST.has(node.type.name)) break;
            pos += 1;
            node = node.firstChild;
          }
          kept = { first, set: DecorationSet.create(state.doc, marks) };
        }
        return kept.set;
      },
    },
  });
});

/** .config() entry: every heading says it is one. */
export function markHeadings(ctx: Ctx) {
  ctx.set(headingAttr.key, () => ({ class: "dk-heading" }));
}
