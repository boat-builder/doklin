// The clipboard: what a copy, a cut and a drag out of the editor hold.
//
// A clipboard holds several versions of one selection, and the app pasted
// into takes the one it reads. A copy here writes three:
//
//   - text/html, for an app that shows formatting (a chat, a mail, a
//     document): headings, lists, tables, bold and links as plain tags, with
//     nothing of this app in them (`tidy`). Left out where there is nothing
//     to format, so words alone land in the style of where they land.
//   - text/plain, for an app that takes text alone. A selection inside one
//     block (part or all of one paragraph, heading, list item, cell or code
//     block) is its words: no `#`, no bullet, no `**`. One that spans blocks
//     is the note's markdown, the only text that keeps a list a list.
//   - `NOTE_TYPE`, this app's own: the markdown that was taken, exactly, and
//     its records. A paste into another note reads that one (`pastedNote`,
//     linkMark.ts), whatever the other two hold.
//
// *Copy as Markdown* (`copyAsMarkdown`) writes the markdown as the text and
// no html, so every app is given the source.
//
// Comments are in none of them: threads never leave a note. And no text ends
// with a line break, which a terminal would take as Return.

import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewOptionsCtx, schemaCtx, serializerCtx } from "@milkdown/kit/core";
import { DOMSerializer, Slice, type Node as ProseNode, type Schema } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { deleteCellSelection } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { uncommented } from "./criticMark";
import { clipboardOf, linkContextCtx, NOTE_TYPE } from "./linkMark";
import { copiedCells } from "./tableClipboard";

/** What a copy holds, by clipboard type. */
export type Copied = {
  /** text/plain. */
  plain: string;
  /** text/html; null when the text says it all. */
  html: string | null;
  /** `NOTE_TYPE`. */
  note: string;
};

/** `markdown`: the source as the text and nothing formatted beside it. */
export type CopyAs = "auto" | "markdown";

/* ---------- What a selection takes ---------- */

/**
 * A selection's content, without a block it only touches. A selection
 * dragged or extended past the end of a line stops at the start of the next
 * block, and one begun at the end of a line starts in a block it has nothing
 * of: neither block is part of what was meant, and with it a heading alone
 * would count as two blocks. One that only reaches from the end of a block
 * to the start of the next has nothing in it.
 */
function taken(state: EditorState): Slice {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) return selection.content();
  let { from, to } = selection;
  const $to = doc.resolve(to);
  if ($to.parent.isTextblock && $to.parentOffset === 0 && $to.depth > 0) {
    const before = Selection.findFrom(doc.resolve($to.before()), -1);
    if (before && before.to >= from) to = before.to;
  }
  const $from = doc.resolve(from);
  if (from < to && $from.parent.isTextblock && $from.parentOffset === $from.parent.content.size && $from.depth > 0) {
    const after = Selection.findFrom(doc.resolve($from.after()), 1);
    if (after && after.from < to) from = after.from;
  }
  // With its parents, as a selection's own content is: a slice of a list
  // item says it is one.
  return doc.slice(from, to, true);
}

/**
 * The block a slice is inside of, cut to what the slice has of it. Null when
 * the slice spans blocks, or is a block taken whole (a node selected, not
 * the text in it): those are structure, and copy as it.
 */
function within(slice: Slice): ProseNode | null {
  let content = slice.content;
  let depth = 0;
  while (content.childCount === 1 && !content.firstChild!.isTextblock && !content.firstChild!.isLeaf) {
    content = content.firstChild!.content;
    depth++;
  }
  const block = content.childCount === 1 ? content.firstChild! : null;
  return block?.isTextblock && slice.openStart > depth && slice.openEnd > depth ? block : null;
}

/* ---------- The formatted version ---------- */

/** Without it a reader may take the bytes for another alphabet. */
const CHARSET = `<meta charset="utf-8">`;

/** What each tag keeps; every other attribute is the editor's own. */
const KEPT: Record<string, string[]> = {
  A: ["href"],
  IMG: ["src", "alt"],
  OL: ["start"],
  TD: ["colspan", "rowspan", "style"],
  TH: ["colspan", "rowspan", "style"],
  CODE: ["class"],
};

const unwrap = (element: Element) => element.replaceWith(...Array.from(element.childNodes));

/**
 * The editor's own rendering made plain tags any app reads. What only means
 * something here is words there: a mention, a link to another note, a
 * picture kept beside the note. The iPhone's reader writes the same tags for
 * a block it copies (ios/DoklinKit/Sources/DoklinKit/Markdown/Copying.swift):
 * change both.
 */
function tidy(root: HTMLElement): HTMLElement {
  const doc = root.ownerDocument;
  for (const pill of Array.from(root.querySelectorAll("span.person-pill"))) pill.replaceWith(doc.createTextNode(pill.textContent ?? ""));
  for (const callout of Array.from(root.querySelectorAll("div.callout"))) {
    const quote = doc.createElement("blockquote");
    const head = callout.querySelector(":scope > .callout-head");
    const body = callout.querySelector(":scope > .callout-body");
    if (head?.textContent) {
      const title = quote.appendChild(doc.createElement("p")).appendChild(doc.createElement("strong"));
      title.textContent = head.textContent;
    }
    if (body) quote.append(...Array.from(body.childNodes));
    callout.replaceWith(quote);
  }
  for (const pre of Array.from(root.querySelectorAll("pre"))) {
    const language = pre.getAttribute("data-language");
    const code = pre.querySelector(":scope > code");
    if (code) {
      code.removeAttribute("class");
      if (language) code.setAttribute("class", `language-${language}`);
    }
  }
  for (const item of Array.from(root.querySelectorAll("li"))) {
    // A list item's text is its own, as other apps write a list: a paragraph
    // in it is read as a gap between items.
    const first = item.firstElementChild;
    const rest = Array.from(item.children).slice(1);
    if (first?.tagName === "P" && rest.every((child) => child.tagName === "UL" || child.tagName === "OL")) unwrap(first);
    if (item.getAttribute("data-item-type") === "task") {
      item.prepend(doc.createTextNode(item.getAttribute("data-checked") === "true" ? "☑ " : "☐ "));
    }
  }
  for (const link of Array.from(root.querySelectorAll("a"))) {
    if (!/^(https?:|mailto:)/i.test(link.getAttribute("href") ?? "")) unwrap(link);
  }
  for (const image of Array.from(root.querySelectorAll("img"))) {
    if (!/^https?:/i.test(image.getAttribute("src") ?? "")) image.replaceWith(doc.createTextNode(image.getAttribute("alt") ?? ""));
  }
  for (const cell of Array.from(root.querySelectorAll("td, th"))) {
    // A cell's text is its own too, and only its side is kept of its style.
    if (cell.children.length === 1 && cell.firstElementChild!.tagName === "P") unwrap(cell.firstElementChild!);
    const side = /text-align:\s*(center|right)/.exec(cell.getAttribute("style") ?? "")?.[1];
    if (side) cell.setAttribute("style", `text-align: ${side}`);
    else cell.removeAttribute("style");
  }
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const kept = KEPT[element.tagName] ?? [];
    for (const name of element.getAttributeNames()) if (!kept.includes(name)) element.removeAttribute(name);
    if (element.tagName === "SPAN" || element.tagName === "DIV") unwrap(element);
  }
  return root;
}

function rendered(schema: Schema, content: ProseNode["content"]): HTMLElement {
  const holder = document.createElement("div");
  holder.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(uncommented(content)));
  return tidy(holder);
}

/* ---------- A copy ---------- */

/**
 * What a copy of `slice` holds. `table`: the slice is cells taken from a
 * table, and this is the table other apps read (`copiedCells`).
 */
export function copied(ctx: Ctx, slice: Slice, as: CopyAs = "auto", table: string | null = null): Copied {
  const schema = ctx.get(schemaCtx);
  const whole = schema.topNodeType.createAndFill(undefined, slice.content);
  const { text, note } = clipboardOf(whole ? ctx.get(serializerCtx)(whole) : "", ctx.get(linkContextCtx.key));
  const markdown = text.replace(/\n+$/, "");
  if (as === "markdown") return { plain: markdown, html: null, note };
  if (table !== null) return { plain: markdown, html: table, note };
  const block = within(slice);
  if (!block) return { plain: markdown, html: CHARSET + rendered(schema, slice.content).innerHTML, note };
  // Words alone need no formatted version: they take the style of where
  // they land. Code is its text.
  const inline = block.type.spec.code ? null : rendered(schema, block.content);
  return {
    plain: block.textBetween(0, block.content.size, "\n"),
    html: inline?.firstElementChild ? CHARSET + inline.innerHTML : null,
    note,
  };
}

/** What a copy of the selection holds; null when there is nothing in it
 *  (no selection, or only the break between two blocks). */
function copiedSelection(ctx: Ctx, state: EditorState, as: CopyAs): Copied | null {
  if (state.selection.empty) return null;
  // Selected cells are a table of their own (tableClipboard.ts); one cell is
  // its text, as text selected in it is.
  const cells = copiedCells(state);
  if (cells) {
    return cells.html === null ? copied(ctx, new Slice(cells.doc.content, 1, 1), as) : copied(ctx, new Slice(cells.doc.content, 0, 0), as, cells.html);
  }
  const slice = taken(state);
  return slice.size > 0 ? copied(ctx, slice, as) : null;
}

/* ---------- The editor's copy, cut and drag ---------- */

function put(data: DataTransfer, copy: Copied) {
  data.setData("text/plain", copy.plain);
  if (copy.html) data.setData("text/html", copy.html);
  data.setData(NOTE_TYPE, copy.note);
}

/** Copy and cut write the three versions. A cut then deletes what it took. */
export const copyPlugin = $prose((ctx) => {
  const handle = (view: EditorView, event: ClipboardEvent, isCut: boolean): boolean => {
    const { state } = view;
    const data = event.clipboardData;
    if (state.selection.empty || !data) return false;
    // With nothing in the selection the clipboard is left as it was.
    const copy = copiedSelection(ctx, state, "auto");
    if (copy) put(data, copy);
    event.preventDefault();
    // A cut where nothing can be edited is a copy: the event comes all the
    // same. A cut empties cells and leaves them in place.
    if (!isCut || !view.editable) return true;
    if (copiedCells(state)) deleteCellSelection(state, view.dispatch);
    else view.dispatch(state.tr.deleteSelection());
    return true;
  };

  return new Plugin({
    key: new PluginKey("doklin-copy"),
    props: {
      handleDOMEvents: {
        copy: (view, event) => handle(view, event, false),
        cut: (view, event) => handle(view, event, true),
      },
    },
  });
});

/* ---------- Copy as Markdown ---------- */

/** How *Copy as Markdown* went: `empty` with nothing selected, `refused`
 *  where nothing was let through to the clipboard. */
export type CopiedAsMarkdown = "copied" | "empty" | "refused";

/**
 * Copy the selection as its markdown source, for every app alike. A command,
 * for whatever has the key or the menu to run (App.tsx; on the iPhone the
 * app's selection menu, ios-editor/main.ts): a code block takes its own keys,
 * so this is no key of the editor's.
 *
 * It runs the browser's own copy, the one way to a clipboard that takes this
 * app's type beside the text, and writes that copy on its way through, ahead
 * of the editor's handler and a code block's. Where the browser runs no copy
 * for a script, the text goes alone.
 */
export async function copyAsMarkdown(ctx: Ctx, view: EditorView): Promise<CopiedAsMarkdown> {
  const copy = copiedSelection(ctx, view.state, "markdown");
  if (!copy) return "empty";
  // Chosen from a menu, the selection is the state's and no longer the
  // page's: focus puts it back. Focus in a code block is the editor's already.
  if (!view.dom.contains(document.activeElement)) view.focus();
  let wrote = false;
  const write = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    put(event.clipboardData, copy);
    event.preventDefault();
    event.stopImmediatePropagation();
    wrote = true;
  };
  document.addEventListener("copy", write, true);
  try {
    document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", write, true);
  }
  if (wrote) return "copied";
  try {
    await navigator.clipboard.writeText(copy.plain);
    return "copied";
  } catch {
    return "refused";
  }
}

/** What to tell the person when *Copy as Markdown* copied nothing; null when it copied. */
export function copyAsMarkdownNotice(went: CopiedAsMarkdown): string | null {
  if (went === "empty") return "Select the text to copy first.";
  if (went === "refused") return "The copy did not reach the clipboard.";
  return null;
}

/** .config() entry: the text of a drag out of the editor is a copy's. The
 *  view's own prop, so it is asked before Milkdown's clipboard plugin. */
export function configureClipboard(ctx: Ctx) {
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    clipboardTextSerializer: (slice: Slice) => copied(ctx, slice).plain,
  }));
}
