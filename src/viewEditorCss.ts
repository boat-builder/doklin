// A view's selectors as the editor's DOM needs them (docs/views.md, *The
// structure a view sees*; docs/architecture.md, *Custom views in the
// editor*). A view is written for the structure every app draws, and a page
// (the worker's) draws exactly that; the editor draws it with elements of
// its own around and instead of some of it. Each selector is rewritten so
// that it picks in the editor what it picks in the structure, with the same
// specificity, and the browser matches it as it matches any stylesheet:
// nothing is walked as the note is typed in. Pure: no DOM.
//
// Where the editor's DOM is not the structure:
//
//   - A named block stands in a `div.dk-part` (src/viewSections.ts), which
//     carries the block's kind (`data-dk-tag`, `data-dk-class`) and name
//     (`data-part`). A step to a block (`>`, `+`, `~`) also steps through
//     that box, and where a block stands is asked of the box.
//   - An item is Crepe's `div.milkdown-list-item-block` holding the `li`:
//     what an item is (its classes, `data-checked`, `data-value`) is on the
//     outer element, which decorations reach, and where it stands is the
//     outer element's; the `li` is the one styled.
//   - A table's `table` stands three wrappers down in `div.dk-table`.
//   - Crepe's own elements (a list item's marker, a code block's editor, a
//     table's frames) are in the note too: what a selector picks without
//     naming a tag is only what the structure has.
//   - A paragraph holding one picture is Crepe's image block; a code block
//     and a figure are Crepe's code block, a figure marked by the drawing.
//   - Widgets (`.ProseMirror-widget`: the block handle's anchor, a tab's +,
//     and Crepe's caret, which takes that class off, at
//     the note's start) and a callout's head stand among blocks and are not
//     counted: `+` steps over up to two widgets.
//   - The title, tags and template containers are the editor's own elements.
//
// Specificity: what is added to a selector is wrapped in `:where()`, and
// where two forms of one step are offered (`:is(a, b)`), the second never
// outweighs the first, so `:is()` takes the first's weight.

import { TABLE_BLOCK, TABLE_FRAME, TABLE_ROOM, TABLE_SCROLLER } from "./tableCells";
import { TABLE_CELL_COPY } from "./tablePane";
import type { AttrTest, Complex, Compound, Pseudo } from "./viewSelector";

/** The class the drawing gives a code block that is drawn as a figure. */
export const FIGURE_CLASS = "dk-v-figure";
/** The editor's elements for the note's title and tags. */
export const TITLE_CLASS = "dk-note-title";
export const TAGS_CLASS = "dk-note-tags";
export const TAG_CLASS = "tag-chip";
const WIDGET = ".ProseMirror-widget";
/** Crepe's caret: a widget at the note's start whose class is its own. */
const CARET = ".prosemirror-virtual-cursor";
const WIDGETS = `:where(${WIDGET}, ${CARET})`;
const PART_BOX = ".dk-part";
const ITEM = ".milkdown-list-item-block";
/** What a selector that names no tag may pick: the structure's elements
 *  but items (picked through their wrapper, `ITEM`), as the editor draws
 *  them; a cell's paragraph is the cell's own. */
const STRUCTURE =
  ":where([data-dk-layout], [data-dk-layout] *, header, section, .body, h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, .callout, .callout-body, .milkdown-code-block, " +
  `.milkdown-image-block, .drive-embed, .${TABLE_BLOCK}, table, tr, th, td, hr, strong, em, del, code, a, img, br, .${TITLE_CLASS}, ` +
  `.${TAGS_CLASS}, .${TAG_CLASS}):where(:not(td > p, th > p, .${TABLE_CELL_COPY} > p, .ProseMirror-trailingBreak))`;
/** What a position counts among: the blocks, not the editor's own. */
const COUNTED = `:where(:not(${WIDGET}, ${CARET}, .callout-head))`;

/** The structure's classes, as the editor's DOM spells them. */
const CLASS: Record<string, string> = { table: TABLE_BLOCK, title: TITLE_CLASS, tags: TAGS_CLASS, tag: TAG_CLASS };

/** Each kind the editor draws with elements of its own, as a list of what
 *  it can be there (for a position among a kind, `:nth-child(… of …)`). */
const KIND: Record<string, string> = {
  p: `p, div.milkdown-image-block, div.drive-embed`,
  pre: `div.milkdown-code-block:not(.${FIGURE_CLASS})`,
  figure: `div.milkdown-code-block.${FIGURE_CLASS}`,
};

/** Kinds that can stand in a part's box: the note's own blocks. */
const BOXED = new Set(["p", "ul", "ol", "blockquote", "pre", "figure", "hr"]);
/** Classes only something that is never named has. */
const NEVER_BOXED = /^(note|body|callout-body|title|tags|tag|task|level-[1-6])$/;

const POSITIONS = new Set(["first-child", "last-child", "only-child", "first-of-type", "last-of-type", "only-of-type", "nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type"]);
const POINTER = new Set(["hover", "focus", "focus-within", "focus-visible", "active"]);

const isPosition = (p: Pseudo) => POSITIONS.has(p.name);
const isPointer = (p: Pseudo) => POINTER.has(p.name);

const nth = (p: Pseudo): string => (p.nth ? `${p.nth.a}n${p.nth.b < 0 ? "" : "+"}${p.nth.b}` : "1");

/** Where a box stands, asked among `among` (the blocks, or a kind's). */
function position(p: Pseudo, tag: string | null): string {
  const kind = tag && tag !== "*" ? `:where(${KIND[tag] ?? tag}, ${PART_BOX}[data-dk-tag="${tag}"])` : COUNTED;
  const among = p.name.endsWith("-of-type") ? kind : COUNTED;
  switch (p.name) {
    case "first-child":
    case "first-of-type":
      return `:nth-child(1 of ${among})`;
    case "last-child":
    case "last-of-type":
      return `:nth-last-child(1 of ${among})`;
    case "only-child":
    case "only-of-type":
      return `:nth-child(1 of ${among}):where(:nth-last-child(1 of ${among}))`;
    case "nth-child":
    case "nth-of-type":
      return `:nth-child(${nth(p)} of ${among})`;
    default:
      return `:nth-last-child(${nth(p)} of ${among})`;
  }
}

const attrText = (a: AttrTest) => (a.op ? `[${a.name}${a.op}"${a.value}"]` : `[${a.name}]`);

/** A compound's tests of itself: classes, attributes, `:not()` and the like. */
function tests(c: Compound): string {
  let s = "";
  for (const name of c.classes) s += `.${CLASS[name] ?? name}`;
  for (const a of c.attrs) s += attrText(a);
  for (const p of c.pseudos) {
    if (p.list) s += `:${p.name}(${p.list.map((x) => written(x, null)).join(", ")})`;
    else if (!isPosition(p) && !isPointer(p)) s += `:${p.name}`;
  }
  return s;
}

const positions = (c: Compound) =>
  c.pseudos
    .filter(isPosition)
    .map((p) => position(p, c.tag))
    .join("");
const pointers = (c: Compound) =>
  c.pseudos
    .filter(isPointer)
    .map((p) => `:${p.name}`)
    .join("");

/** The element a compound picks, as the editor draws it; `at`: where it
 *  stands, asked of the element itself. */
function element(c: Compound, at: boolean): string {
  const rest = tests(c) + (at ? positions(c) : "");
  switch (c.tag) {
    case "div":
    case "span":
      // Template containers only. Leave Crepe's wrappers, text surfaces
      // and the comment marks (including the active decoration) alone.
      return `${c.tag}:where([data-dk-layout], [data-dk-layout] *):where(:not([data-dk-field], [data-dk-field] *))${rest}${pointers(c)}`;
    case "li":
      return `:is(:where(${ITEM})${rest} > li, :where([data-dk-layout]) li${rest})${pointers(c)}`;
    case "p":
      return `:is(p:where(:not(td > p, th > p, .${TABLE_CELL_COPY} > p)), div:where(.milkdown-image-block, .drive-embed))${rest}${pointers(c)}`;
    case "pre":
    case "figure":
      return `div:where(${KIND[c.tag]})${rest}${pointers(c)}`;
    case null:
    case "*":
      return `${c.tag ?? ""}${STRUCTURE}${rest}${pointers(c)}`;
    default:
      return `${c.tag}${rest}${pointers(c)}`;
  }
}

/** Whether a compound may pick a block that stands in a part's box. */
function boxable(c: Compound): boolean {
  if (c.tag && c.tag !== "*" && !BOXED.has(c.tag)) return false;
  return !c.classes.some((name) => NEVER_BOXED.test(name));
}

/** A part's box that holds what a compound picks, by what the box says of
 *  its block; null where it cannot say (a test with steps in it). */
function boxOf(c: Compound): string | null {
  let s = "";
  if (c.tag && c.tag !== "*") s += `[data-dk-tag="${c.tag}"]`;
  for (const name of c.classes) s += /^(table|callout|callout-[a-z]+)$/.test(name) ? `[data-dk-class~="${name}"]` : `[data-part="${name}"]`;
  for (const a of c.attrs) s += attrText(a);
  for (const p of c.pseudos) {
    if (!p.list) continue;
    const inner: string[] = [];
    for (const x of p.list) {
      if (x.compounds.length !== 1) return null;
      const box = boxOf(x.compounds[0]);
      if (box === null) return null;
      inner.push(`${PART_BOX}${box}`);
    }
    s += `:${p.name}(${inner.join(", ")})`;
  }
  return s;
}

type Forms = { element: string; box: string };

const anyTag = (c: Compound) => c.tag === null || c.tag === "*";

/** Whether a place asked of a table holds for it: it is its box's only
 *  child, so only what the first and the last child are. */
function holdsAlone(p: Pseudo): boolean {
  if (!p.name.startsWith("nth-")) return true;
  const { a, b } = p.nth ?? { a: 0, b: 1 };
  // a·n + b = 1 for some n ≥ 0.
  return a === 0 ? b === 1 : (1 - b) % a === 0 && (1 - b) / a >= 0;
}

/** One compound after `left` (what comes before it, its step included):
 *  the element it picks, and the box that stands among its neighbours
 *  (itself, the part's box around it, an item's wrapper). `child`: the
 *  step to it is `>`, `+` or `~`, so it stands right under or beside what
 *  comes before. Each form after the first adds nothing to the weight
 *  (`:where()`), so `:is()` of them weighs what the structure's does. */
function step(left: string, c: Compound, child: boolean, wantBox: boolean): Forms {
  const at = positions(c);
  const point = pointers(c);
  const bare = left + element(c, true);
  const elements = [bare];
  const boxes = [bare];
  if (boxable(c)) {
    // Down any number of steps, a block in a part's box is reached as it
    // is; right under or beside something, or asked where it stands, it is
    // reached through the box.
    if (child || at !== "") elements.push(`${left}:where(${PART_BOX})${at} > ${element(c, false)}`);
    if (wantBox) {
      const said = boxOf(c);
      boxes.push(`${left}:where(${said === null ? `${PART_BOX}:has(> ${element(c, false)})` : `${PART_BOX}${said}`})${at}${point}`);
    }
  }
  // An item, when no tag says what it is: through its wrapper.
  if (anyTag(c) && c.classes.every((name) => name === "task")) {
    const wrapper = `${left}:where(${ITEM})${tests(c)}${at}`;
    elements.push(`${wrapper} > :where(li)${point}`);
    boxes.push(wrapper + point);
  }
  // A table right under its `div.table`: through the wrappers between.
  if (anyTag(c) && !c.classes.length && child && !wantBox && c.pseudos.filter(isPosition).every(holdsAlone)) {
    elements.push(`${left}:where(.${TABLE_ROOM}) > :where(.${TABLE_SCROLLER}) > :where(.${TABLE_FRAME}) > :where(table)${tests(c)}${point}`);
  }
  const one = (list: string[]) => (list.length === 1 ? list[0] : `:is(${list.join(", ")})`);
  return { element: one(elements), box: wantBox ? one(boxes) : one(elements) };
}

/** A selector for the editor's DOM, from `scope` (the editor's id; null
 *  inside `:not()` and the like, where it is asked of one element). */
function written(c: Complex, scope: string | null): string {
  const n = c.compounds.length;
  // One compound in `:not()` and the like is a test of the element the
  // compound around it picks (an item's wrapper, for an item), so it is
  // written as that element is tested: with no forms of its own.
  if (scope === null && n === 1) {
    const only = c.compounds[0];
    return anyTag(only) ? tests(only) + positions(only) + pointers(only) || "*" : element(only, true);
  }
  const wantsBox = (k: number) => k + 1 < n && (c.combinators[k] === "+" || c.combinators[k] === "~");
  let forms: Forms;
  let k = 0;
  const head = c.compounds[0];
  if (scope !== null && head.classes.includes("note")) {
    const self = scope + pointers(head);
    forms = { element: self, box: self };
    k = 1;
  } else {
    forms = step(scope === null ? "" : `${scope} `, head, false, wantsBox(0));
    k = 1;
  }
  for (; k < n; k++) {
    const by = c.combinators[k - 1];
    const left =
      by === " "
        ? `${forms.element} `
        : by === ">"
          ? `${forms.element} > `
          : by === "+"
            ? `:is(${forms.box}, ${forms.box} + ${WIDGETS}, ${forms.box} + ${WIDGETS} + ${WIDGETS}) + `
            : `${forms.box} ~ `;
    const next = c.compounds[k];
    // A projected paragraph's inline marks are inside its own editable
    // surface. In the page they are direct children of the template.
    const inline = next.tag && ["a", "strong", "em", "code", "del", "img", "br"].includes(next.tag);
    const throughField = by === ">" && inline ? `:is(${forms.element}, ${forms.element} > :where([data-dk-field])) > ` : left;
    forms = step(throughField, next, by !== " ", wantsBox(k));
  }
  const last = c.compounds[n - 1];
  return last.element ? `${forms.element}::${last.element}` : forms.element;
}

/** `viewCss`'s `write` for the editor: a selector of the view, scoped to
 *  the editor's element (`scope`, its id). */
export function editorSelector(c: Complex, scope: string): string {
  return written(c, scope);
}

/** Keep an editable surface intact while giving its inline children the
 *  layout the template gives them on a page. Keep the field's own box for
 *  caret placement and selection. */
export function editorFieldLayout(selector: string, display: string): string {
  const field = `:is(${selector}) > :where([data-dk-field])`;
  if (!/^(inline-)?flex$/i.test(display)) return `${field} { display: inline; }\n`;
  return `${field} { display: flex; flex: 1 1 auto; gap: inherit; align-items: inherit; justify-content: inherit; flex-flow: inherit; min-width: 0; }\n`;
}
